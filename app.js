import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app-check.js";
import { getDatabase, ref, push, onValue, off, remove, update, get, runTransaction, increment, query, orderByChild, equalTo, limitToLast, onChildAdded } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL, deleteObject } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged, updateProfile, updatePassword, sendPasswordResetEmail, sendEmailVerification, EmailAuthProvider, deleteUser, reauthenticateWithCredential } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyAtOgpco-AvbSTpXnktU5SO2oNmocuY_0g",
    authDomain: "orontes-886a3.firebaseapp.com",
    databaseURL: "https://orontes-886a3-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "orontes-886a3",
    storageBucket: "orontes-886a3.appspot.com",
    messagingSenderId: "220241708945",
    appId: "1:220241708945:web:1a638ad256a7872282fc30",
    measurementId: "G-WP8LYJG7N9"
};
const app = initializeApp(firebaseConfig);

/* App Check: veritabanına yalnızca bu siteden gelen isteklerin ulaşmasını sağlar.
   Firebase Console > App Check bölümünde reCAPTCHA v3 anahtarı oluşturup aşağıya yapıştır.
   Anahtar boşken App Check devre dışı kalır, site normal çalışır. */
const APP_CHECK_SITE_KEY = '';
if (APP_CHECK_SITE_KEY) {
    try {
        initializeAppCheck(app, {
            provider: new ReCaptchaV3Provider(APP_CHECK_SITE_KEY),
            isTokenAutoRefreshEnabled: true
        });
    } catch (err) {
        console.warn('App Check başlatılamadı:', err);
    }
}
const db = getDatabase(app);
const auth = getAuth(app);

/* Fotoğraf deposu (Firebase Storage, Blaze planında açılır). Kova adı Firebase Console > Storage sayfasının üstünde yazar.
   Depo açılana kadar fotoğraflar ücretsiz planda veritabanına kaydedilir: ilanda küçük önizleme,
   büyük fotoğraf ayrı "listingImages" düğümünde. Depo açıldığı gün yeni fotoğraflar otomatik olarak depoya gider. */
const STORAGE_BUCKET = 'gs://orontes-886a3.firebasestorage.app';
/* Depo AÇIK MI? Ücretsiz planda (Spark) Storage yok; false kalmalı.
   Kapalı depoya yükleme denemesi Firebase'in otomatik tekrar denemeleri yüzünden dakikalarca
   asılı kalıyordu (fotoğraflı ilan 4-5 dk). Blaze'e geçip Storage'ı açınca bunu true yap. */
const STORAGE_ENABLED = false;
let storage = null;
if (STORAGE_ENABLED) {
    try {
        storage = getStorage(app, STORAGE_BUCKET);
        // Depo yanıt vermezse dakikalarca beklemek yerine kısa sürede vazgeçip ücretsiz yönteme geç
        storage.maxUploadRetryTime = 15000;
        storage.maxOperationRetryTime = 15000;
    } catch (err) { console.warn('Fotoğraf deposu başlatılamadı:', err); }
}
window.AVAILABLE_REVIEW_BADGES = ["Hızlı Teslimat", "Doğal / Organik Ürün", "İyi İletişim", "Güvenilir", "Kaliteli Hizmet", "Özenli Paketleme"];
/* ---------------------------------------------------------------------------
   BİLDİRİM DURUMU
   seenNotifications    : gelen kutusunda GÖRÜLDÜ  → kırmızı rozeti sıfırlar
   toastedNotifications : yeşil kutu GÖSTERİLDİ    → aynı olay için bir daha çıkmaz
   Her ikisi de kullanıcı profiline yazılır; sayfa yenilense de korunur.
   --------------------------------------------------------------------------- */
window.seenNotifications = {};
window.toastedNotifications = {};
window.pendingOffersCount = 0;
window.harvestAlertCount = 0;
window.priceAlertCount = 0;
window.currentPendingOfferIds = [];
window.offerResultCount = 0;     // gönderdiğim tekliflerin sonucu (onay / ret)
window.systemNotifCount = 0;     // yönetimden gelen bildirimler (şikâyet / sorun sonucu)
window.offerResultNotifs = [];
window.systemNotifs = [];

window.notifKeyOffer = function (offerId) { return 'offer_' + offerId; };
window.notifKeyOfferResult = function (offerId, status) { return 'offerres_' + offerId + '_' + status; };
window.notifKeySystem = function (id) { return 'sys_' + id; };
window.notifKeyPrice = function (listingId, changeDate) { return 'price_' + listingId + '_' + (changeDate || 0); };

window.isNotifSeen = function (key) {
    return !!(key && window.seenNotifications && window.seenNotifications[key]);
};

/* Aynı olay için yeşil bilgilendirme kutusunu YALNIZCA BİR KEZ gösterir */
window.maybeToastOnce = function (key, message, type) {
    if (!key || !window.currentUser) return;
    if (window.toastedNotifications && window.toastedNotifications[key]) return;

    window.showToast(message, type);

    if (!window.toastedNotifications) window.toastedNotifications = {};
    window.toastedNotifications[key] = true;
    if (window.userExtraData) {
        if (!window.userExtraData.toastedNotifications) window.userExtraData.toastedNotifications = {};
        window.userExtraData.toastedNotifications[key] = true;
    }
    try {
        update(ref(db, 'users/' + window.currentUser.uid + '/toastedNotifications'), { [key]: true });
    } catch (err) {
        console.warn('Bildirim durumu kaydedilemedi:', err);
    }
};

/* Favori ilanlardaki fiyat değişimlerini tek kaynaktan üretir */
window.getPriceAlerts = function () {
    const out = [];
    const favs = (window.userExtraData && window.userExtraData.favorites) || {};
    Object.keys(favs).forEach(favId => {
        const item = window.findListing(favId);
        if (!item || !item.priceHistory || !item.priceHistory.length) return;
        const last = item.priceHistory[item.priceHistory.length - 1];
        if (item.price === last.price) return;
        out.push({
            id: 'alert_' + item.id,
            key: window.notifKeyPrice(item.id, last.date),
            type: 'price_alert',
            listingId: item.id,
            listingTitle: item.title,
            oldPrice: last.price,
            newPrice: item.price,
            date: last.date,
            isDrop: item.price < last.price
        });
    });
    return out;
};

/* Fiyat bildirimlerini işler: rozeti günceller + (bir kez) yeşil kutu gösterir */
window.processPriceAlerts = function () {
    if (!window.currentUser) { window.priceAlertCount = 0; window.updateNotificationBadge(); return; }

    const alerts = window.getPriceAlerts();
    window.priceAlertCount = alerts.filter(a => !window.isNotifSeen(a.key)).length;

    alerts.forEach(a => {
        const verb = a.isDrop ? 'düştü' : 'yükseldi';
        window.maybeToastOnce(
            a.key,
            `İlgilendiğiniz "${a.listingTitle}" ilanında fiyat ${verb}! (${a.oldPrice} TL ➔ ${a.newPrice} TL)`,
            a.isDrop ? 'success' : 'warning'
        );
    });

    window.updateNotificationBadge();
};

/* Gönderdiğim tekliflerin sonucu: karşı taraf onaylayınca / reddedince bildirim.
   Yalnızca karar zamanı (statusAt) kayıtlı tekliflere bakılır; böylece bu özellikten
   önce verilmiş eski kararlar toplu bildirim olarak düşmez. */
window.processOfferResults = function (offersObj) {
    const out = [];
    Object.keys(offersObj || {}).forEach(id => {
        const o = offersObj[id];
        if (!o || !o.statusAt) return;
        if (o.status !== 'Onaylandı' && o.status !== 'Reddedildi') return;
        out.push({
            id: id,
            key: window.notifKeyOfferResult(id, o.status),
            status: o.status,
            title: o.listingTitle || 'İlan'
        });
    });
    window.offerResultNotifs = out;
    window.offerResultCount = out.filter(n => !window.isNotifSeen(n.key)).length;

    out.forEach(n => {
        window.maybeToastOnce(
            n.key,
            n.status === 'Onaylandı'
                ? `✅ "${n.title}" için gönderdiğiniz teklif kabul edildi! Gelen kutunuza bakın.`
                : `"${n.title}" için gönderdiğiniz teklif reddedildi.`,
            n.status === 'Onaylandı' ? 'success' : 'warning'
        );
    });
    window.updateNotificationBadge();
};

/* Yönetimden gelen bildirimleri işler: rozeti günceller + (bir kez) yeşil kutu gösterir */
window.processSystemNotifs = function (obj) {
    const out = Object.keys(obj || {})
        .map(id => Object.assign({}, obj[id] || {}, { id: id, key: window.notifKeySystem(id) }))
        .filter(n => n.title);
    window.systemNotifs = out;
    window.systemNotifCount = out.filter(n => !window.isNotifSeen(n.key)).length;
    out.forEach(n => window.maybeToastOnce(n.key, `🛡️ ${n.title}. Gelen kutunuza bakın.`, 'success'));
    window.updateNotificationBadge();
};

/* Yönetici: bir kullanıcının gelen kutusuna bildirim yazar */
window.sendSystemNotification = async function (uid, type, title, body) {
    if (!uid || !window.isCurrentUserAdmin()) return false;
    try {
        await push(ref(db, 'notifications/' + uid), {
            type: type,
            title: String(title || '').slice(0, 200),
            body: String(body || '').slice(0, 1000),
            date: Date.now()
        });
        return true;
    } catch (err) {
        console.warn('Bildirim gönderilemedi:', err);
        return false;
    }
};

/* Şikâyet sonucunu şikâyet edene ve ilan sahibine bildirir.
   İlan sahibine şikâyet edenin kimliği SÖYLENMEZ. */
window.notifyReportResult = async function (r) {
    const title = r.listingTitle ? `"${r.listingTitle}"` : 'Bir ilan';
    const ok = r.status === window.REPORT_STATUS.RESOLVED;
    const removed = !!r.listingRemoved;

    if (r.reporterUid) {
        await window.sendSystemNotification(r.reporterUid, 'report_result',
            ok ? 'Şikâyetiniz incelendi: işlem yapıldı' : 'Şikâyetiniz incelendi: reddedildi',
            ok
                ? `${title} için yaptığınız şikâyet haklı bulundu${removed ? ' ve ilan yayından kaldırıldı' : ''}. Teşekkür ederiz.`
                : `${title} için yaptığınız şikâyet incelendi; kurallara aykırı bir durum bulunmadı.`);
    }
    if (r.listingOwnerUid && r.listingOwnerUid !== r.reporterUid) {
        await window.sendSystemNotification(r.listingOwnerUid, 'report_about_you',
            ok
                ? (removed ? 'İlanınız yayından kaldırıldı' : 'İlanınızla ilgili bir şikâyet haklı bulundu')
                : 'İlanınızla ilgili bir şikâyet incelendi',
            ok
                ? `${title} ilanınız hakkında yapılan bir şikâyet incelendi ve haklı bulundu (sebep: ${r.reason || 'belirtilmedi'})${removed ? '; ilan yayından kaldırıldı' : ''}. Lütfen kullanım koşullarına uyun.`
                : `${title} ilanınız hakkında yapılan bir şikâyet incelendi ve ilanınızda sorun bulunmadı. Bir şey yapmanız gerekmiyor.`);
    }
};

/* Sorun bildirimi sonucunu bildirene ve karşı tarafa bildirir (bildirenin adı yazılmaz). */
window.notifyDisputeResult = async function (d) {
    const ctx = d.contextTitle ? `"${d.contextTitle}"` : 'Bir işlem';
    const ok = d.status === window.DISPUTE_STATUS.RESOLVED;

    if (d.reporterUid) {
        await window.sendSystemNotification(d.reporterUid, 'dispute_result',
            ok ? 'Sorun bildiriminiz çözüldü' : 'Sorun bildiriminiz reddedildi',
            `${ctx} ile ilgili sorun bildiriminiz incelendi ve ${ok ? 'çözüldü olarak kapatıldı' : 'reddedildi'}.`);
    }
    if (d.counterpartyUid && d.counterpartyUid !== d.reporterUid) {
        await window.sendSystemNotification(d.counterpartyUid, 'dispute_about_you',
            'Sizinle ilgili bir sorun bildirimi incelendi',
            `${ctx} işleminizle ilgili bir sorun bildirimi yapıldı ve incelendi. Sonuç: ${ok ? 'çözüldü olarak kapatıldı' : 'reddedildi, sizin açınızdan bir sorun bulunmadı'}.`);
    }
};

window.globalMapInstance = null;
window.markerClusterGroup = null;

window.showErrorPage = function(statusCode = 400, message = "Kötü İstek (Bad Request)") {
    document.body.innerHTML = `
        <div style="height:100vh; width:100vw; display:flex; flex-direction:column; justify-content:center; align-items:center; background-color:#f8f9fa; color:#1a1a1a; font-family:sans-serif; text-align:center; padding:20px; z-index:999999; position:fixed; top:0; left:0;">
            <i class="fa-solid fa-triangle-exclamation" style="font-size: 60px; color:#dc2626; margin-bottom: 20px;"></i>
            <h1 style="font-size: 80px; margin:0; color:#dc2626; font-weight: 900; line-height: 1;">${statusCode}</h1>
            <h2 style="font-size: 24px; margin-top:10px; font-weight: bold;">${message}</h2>
            <p style="color:#666; margin-top:15px; max-width:400px; font-size: 15px;">Sistem isteğinizi işleyemedi veya geçersiz bir veri gönderildi. Lütfen sayfayı yenileyerek tekrar deneyin.</p>
            <button onclick="window.location.reload()" style="margin-top:25px; padding:12px 24px; background:#10b981; color:#fff; border:none; border-radius:8px; cursor:pointer; font-weight:bold; font-size: 16px; box-shadow: 0 4px 6px rgba(16,185,129,0.3); transition: transform 0.2s;">
                <i class="fa-solid fa-rotate-right" style="margin-right: 8px;"></i> Sayfayı Yenile
            </button>
        </div>
    `;
};

window.showToast = function(message, type = 'success', opts) {
    opts = opts || {};
    const toast = document.createElement('div');
    toast.innerHTML = `<div style="display:flex; align-items:center; gap:10px;">
        <i class="fa-solid ${type === 'error' ? 'fa-circle-exclamation' : (type === 'warning' ? 'fa-triangle-exclamation' : 'fa-circle-check')}"></i>
        <span class="orontes-toast-text"></span>
    </div>`;
    toast.querySelector('.orontes-toast-text').textContent = String(message == null ? '' : message);
    toast.style.position = 'fixed';
    toast.style.bottom = '20px';
    toast.style.right = '20px';
    toast.style.padding = '14px 24px';
    toast.style.borderRadius = '12px';
    toast.style.color = '#fff';
    toast.style.fontWeight = '500';
    toast.style.fontFamily = 'inherit';
    toast.style.fontSize = '14px';
    toast.style.zIndex = '99999';
    toast.style.boxShadow = '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)';
    toast.style.transition = 'all 0.4s cubic-bezier(0.68, -0.55, 0.265, 1.55)';
    toast.style.transform = 'translateY(100px)';
    toast.style.opacity = '0';
    toast.style.maxWidth = '350px';
    toast.style.lineHeight = '1.4';
    
    if (type === 'error') toast.style.backgroundColor = '#ef4444';
    else if (type === 'warning') toast.style.backgroundColor = '#f59e0b';
    else toast.style.backgroundColor = '#10b981';

    if (typeof opts.onClick === 'function') {
        toast.style.cursor = 'pointer';
        toast.setAttribute('role', 'button');
        toast.title = opts.title || '';
        if (opts.actionText) {
            const act = document.createElement('div');
            act.textContent = opts.actionText;
            act.style.cssText = 'margin-top:6px; font-weight:700; text-decoration:underline;';
            toast.appendChild(act);
        }
        toast.addEventListener('click', () => {
            toast.remove();
            opts.onClick();
        });
    }

    document.body.appendChild(toast);
    
    setTimeout(() => {
        toast.style.transform = 'translateY(0)';
        toast.style.opacity = '1';
    }, 10);

    setTimeout(() => {
        toast.style.transform = 'translateY(20px)';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 400);
    }, opts.duration || 5000);
};

/* ---------------------------------------------------------------------------
   ERKEN TANIM: Dosyanın ilerleyen bölümlerindeki modüller yüklenene kadar
   güvenli varsayılanlar. Modül 3 bunları tam sürümleriyle değiştirir.
   --------------------------------------------------------------------------- */
window.currentLang = window.currentLang || 'tr';

window.orontesT = function (key, trText) {
    if (window.currentLang === 'ar' && window.I18N_AR && window.I18N_AR[key]) return window.I18N_AR[key];
    return trText !== undefined ? trText : key;
};

window.t = window.orontesT;   // kısa takma ad (dışarıdan ezilse bile orontesT çalışmaya devam eder)

window.jsAttr = function (v) {
    return String(v === null || v === undefined ? '' : v)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\r/g, '')
        .replace(/\n/g, '\\n')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
};

window.db = db;
window.ref = ref;
window.push = push;
window.remove = remove;
window.update = update;
window.get = get;
window.runTransaction = runTransaction;
window.query = query;
window.orderByChild = orderByChild;
window.equalTo = equalTo;
window.limitToLast = limitToLast;
window.off = off;
window.onChildAdded = onChildAdded;
window.reauthenticateWithCredential = reauthenticateWithCredential;

window.currentUser = null;
window.userExtraData = { favorites: {}, offers: {}, avatar: '' };
window.listings = [];
window.filteredListings = [];
window.currentViewMode = 'grid';
window.activeListingId = null;
window.mapInstance = null;
window.formMapInstance = null;
window.formMarker = null;
window.activeOffersListener = null;
window.activeOffersQuery = null;
window.activeOutgoingOffersListener = null;
window.activeOutgoingOffersQuery = null;
window.activeSystemNotifRef = null;
window.activeSystemNotifListener = null;

window.pendingOffersCount = 0;

window.currentPage = 1;
window.itemsPerPage = 12;

window.catModalCurrentPage = 1;
window.catModalItemsPerPage = 5;
window.currentCategoryModalData = [];

window.sanitizeUsernameKey = function(name) {
    return String(name || '').trim().toLowerCase().replace(/[.#$\[\]\/\s]+/g, '_');
};

window.MAX_IMAGE_SIZE_MB = 8;

window.checkFileSize = function(inputEl) {
    const file = inputEl.files && inputEl.files[0];
    if (!file) return;
    const sizeMb = file.size / (1024 * 1024);
    if (sizeMb > window.MAX_IMAGE_SIZE_MB) {
        window.showToast(`Seçtiğiniz görsel ${sizeMb.toFixed(1)}MB — izin verilen en fazla ${window.MAX_IMAGE_SIZE_MB}MB.`, 'error');
        inputEl.value = '';
    }
};

window.compressImage = function(file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type || !file.type.startsWith('image/')) {
            reject(new Error('Lütfen geçerli bir görsel dosyası seçin.'));
            return;
        }
        const sizeMb = file.size / (1024 * 1024);
        if (sizeMb > window.MAX_IMAGE_SIZE_MB) {
            reject(new Error(`Görsel çok büyük (${sizeMb.toFixed(1)}MB). Maksimum ${window.MAX_IMAGE_SIZE_MB}MB olmalıdır.`));
            return;
        }
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Dosya okunamadı. Lütfen tekrar deneyin.'));
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Görsel işlenemedi. Lütfen başka bir dosya deneyin.'));
            img.src = event.target.result;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const MAX_WIDTH = 800;
                const MAX_HEIGHT = 800;
                let width = img.width;
                let height = img.height;

                if (width > height && width > MAX_WIDTH) {
                    height *= MAX_WIDTH / width;
                    width = MAX_WIDTH;
                } else if (height > MAX_HEIGHT) {
                    width *= MAX_HEIGHT / height;
                    height = MAX_HEIGHT;
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                resolve(canvas.toDataURL('image/jpeg', 0.7)); 
            };
        };
    });
};

onAuthStateChanged(auth, async (user) => {
    // E-postası doğrulanmamış kullanıcıyı UI tarafında login yapmamak için kontrol
    if (user && !user.emailVerified) {
        window.currentUser = null;
        const loggedOutBox = document.getElementById('auth-logged-out');
        const loggedInBox = document.getElementById('auth-logged-in');
        if (loggedOutBox) loggedOutBox.classList.remove('hidden');
        if (loggedInBox) loggedInBox.classList.add('hidden');
        return;
    }

    window.currentUser = user;
    const loggedOutBox = document.getElementById('auth-logged-out');
    const loggedInBox = document.getElementById('auth-logged-in');

    if (window.activeOffersListener && window.activeOffersQuery) {
        off(window.activeOffersQuery, 'value', window.activeOffersListener);
        window.activeOffersListener = null;
    }
    
    if (window.activeOutgoingOffersListener && window.activeOutgoingOffersQuery) {
        off(window.activeOutgoingOffersQuery, 'value', window.activeOutgoingOffersListener);
        window.activeOutgoingOffersListener = null;
    }

    if (window.activeSystemNotifListener && window.activeSystemNotifRef) {
        off(window.activeSystemNotifRef, 'value', window.activeSystemNotifListener);
        window.activeSystemNotifListener = null;
    }

    if (user) {
        if (loggedOutBox) loggedOutBox.classList.add('hidden');
        if (loggedInBox) loggedInBox.classList.remove('hidden');
        
        window.loginSessionTime = Date.now();
        
        const userRef = ref(db, 'users/' + user.uid);
        try {
            const snap = await get(userRef);
            if (snap.exists()) {
                window.userExtraData = snap.val();
                if(!window.userExtraData.favorites) window.userExtraData.favorites = {};
            } else {
                window.userExtraData = { favorites: {}, avatar: '' };
            }
            // Bildirim durumu: hepsi KİMLİK ile izlenir (cihaz saat farkından etkilenmez)
            window.lastInboxSeen = Number(window.userExtraData.lastInboxSeen) || 0;
            window.seenNotifications = window.userExtraData.seenNotifications || {};
            window.toastedNotifications = window.userExtraData.toastedNotifications || {};
        } catch(err) {
            console.error("Kullanıcı verisi çekilemedi:", err);
            window.userExtraData = { favorites: {}, avatar: '' };
        }

        if (typeof window.refreshHarvestAlertBadge === 'function') window.refreshHarvestAlertBadge();
        // Hasat takvimi kullanıcı verisi gelmeden çizilmiş olabilir: "Bildirim Açık" düğmeleri doğru görünsün
        if (typeof window.renderHarvestCalendar === 'function') window.renderHarvestCalendar();
        if (typeof window.refreshAdminButton === 'function') window.refreshAdminButton();
        if (typeof window.checkStaleListings === 'function') setTimeout(() => window.checkStaleListings(), 4000);

        window.activeOffersQuery = query(ref(db, 'offers'), orderByChild('sellerUid'), equalTo(user.uid));
        window.activeOffersListener = onValue(window.activeOffersQuery, (snapshot) => {
            let count = 0;
            let newlyAdded = false;
            
            const pendingIds = [];
            snapshot.forEach(child => {
                const offer = child.val();
                if(offer.status === 'Beklemede') {
                    pendingIds.push(child.key);
                    // Rozet yalnızca HENÜZ GÖRÜLMEMİŞ teklifleri sayar
                    if (!window.isNotifSeen(window.notifKeyOffer(child.key))) count++;
                    if (offer.date > window.loginSessionTime && (Date.now() - offer.date) < 10000) {
                        newlyAdded = true;
                    }
                }
            });
            window.currentPendingOfferIds = pendingIds;

            window.pendingOffersCount = count;
            window.updateNotificationBadge();

            if (newlyAdded) window.showToast("🔔 Yeni bir teklif aldınız! Gelen kutunuzu kontrol edin.", "success");

            const offersTabContent = document.getElementById('tab-content-offers');
            if (offersTabContent && !offersTabContent.classList.contains('hidden')) window.loadIncomingOffers();
        });

        window.activeOutgoingOffersQuery = query(ref(db, 'offers'), orderByChild('buyerUid'), equalTo(user.uid));
        window.activeOutgoingOffersListener = onValue(window.activeOutgoingOffersQuery, (snapshot) => {
            // Gönderdiğim teklif onaylanınca / reddedilince rozet + yeşil kutu
            window.processOfferResults(snapshot.val() || {});
            const offersTabContent = document.getElementById('tab-content-offers');
            if (offersTabContent && !offersTabContent.classList.contains('hidden')) {
                window.loadIncomingOffers();
            }
        });

        // Yönetimden gelen bildirimler (şikâyet ve sorun bildirimi sonuçları)
        window.activeSystemNotifRef = ref(db, 'notifications/' + user.uid);
        window.activeSystemNotifListener = onValue(window.activeSystemNotifRef, (snapshot) => {
            window.processSystemNotifs(snapshot.val() || {});
            const offersTabContent = document.getElementById('tab-content-offers');
            if (offersTabContent && !offersTabContent.classList.contains('hidden')) {
                window.loadIncomingOffers();
            }
        }, (err) => console.warn('Bildirimler okunamadı:', err));

    } else {
        if (loggedOutBox) loggedOutBox.classList.remove('hidden');
        if (loggedInBox) loggedInBox.classList.add('hidden');
        window.userExtraData = { favorites: {}, avatar: '' };
        window.pendingOffersCount = 0;
        window.harvestAlertCount = 0;
        window.priceAlertCount = 0;
        window.offerResultCount = 0;
        window.systemNotifCount = 0;
        window.offerResultNotifs = [];
        window.systemNotifs = [];
        window.lastInboxSeen = 0;
        window.seenNotifications = {};
        window.toastedNotifications = {};
        window.currentPendingOfferIds = [];
        window.updateNotificationBadge();
        if (typeof window.renderHarvestCalendar === 'function') window.renderHarvestCalendar();
        if (typeof window.refreshAdminButton === 'function') window.refreshAdminButton();
    }
    window.filterListings();
});

window.updateNotificationBadge = function() {
    const badge = document.getElementById('notification-badge');
    const totalNotifications = (window.pendingOffersCount || 0)
        + (window.harvestAlertCount || 0)
        + (window.priceAlertCount || 0)
        + (window.offerResultCount || 0)
        + (window.systemNotifCount || 0);
    if (badge) {
        if (totalNotifications > 0) {
            badge.innerText = totalNotifications > 99 ? '99+' : totalNotifications;
            badge.classList.remove('hidden');
            badge.style.display = 'flex';
        } else {
            badge.classList.add('hidden');
            badge.style.display = 'none';
        }
    }
};


/* İlan arama: ana listede (son 60 ilan) yoksa önbellekten bakar.
   Hesabım > İlanlarım / Favorilerim ve eski bağlantılar 60'tan eski ilanları da görebilsin diye. */
window.extraListings = window.extraListings || {};
window.findListing = function (id) {
    if (!id) return null;
    return (window.listings || []).find(l => l.id === id) || window.extraListings[id] || null;
};
window.cacheListings = function (obj) {
    Object.entries(obj || {}).forEach(([id, val]) => { if (val) window.extraListings[id] = { id, ...val }; });
};
window.fetchMyListings = async function () {
    if (!window.currentUser) return [];
    try {
        const snap = await get(query(ref(db, 'listings'), orderByChild('uid'), equalTo(window.currentUser.uid)));
        window.cacheListings(snap.val());
    } catch (err) { console.warn('İlanlarım okunamadı:', err); }
    return Object.values(window.extraListings).filter(l => l.uid === window.currentUser.uid);
};
window.fetchListingsByIds = async function (ids) {
    const missing = (ids || []).filter(id => !window.findListing(id));
    await Promise.all(missing.map(async id => {
        try {
            const snap = await get(ref(db, 'listings/' + id));
            if (snap.exists()) window.extraListings[id] = { id, ...snap.val() };
        } catch (err) { /* silinmiş ya da okunamadı */ }
    }));
};
window.openMissingListing = async function (id) {
    await window.fetchListingsByIds([id]);
    if (window.findListing(id)) { openDetailModal(id); return; }
    window.showToast("Bu ilan kaldırılmış veya artık yayında değil.", "warning");
};

window.activeDbListener = null;
window.activeQuery = null;
window.lastFetchedCategory = null;

window.triggerDatabaseFilter = function(category = '') {
    let q;
    if (category) {
        q = query(ref(db, 'listings'), orderByChild('category'), equalTo(category), limitToLast(150));
    } else {
        q = query(ref(db, 'listings'), orderByChild('date'), limitToLast(60));
    }

    if (window.activeQuery && window.activeDbListener) {
        off(window.activeQuery, 'value', window.activeDbListener);
    }

    window.activeQuery = q;
    window.activeDbListener = onValue(q, (snapshot) => {
        const items = [];
        snapshot.forEach((childSnapshot) => {
            items.push({ id: childSnapshot.key, ...childSnapshot.val() });
        });
        
        window.listings = items;
        window.listingsLoaded = true;

        // Favori fiyat değişimleri: rozeti güncelle, yeşil kutuyu olay başına bir kez göster
        if (typeof window.processPriceAlerts === 'function') window.processPriceAlerts();

        window.executeLocalFilters();
        window.updateMarqueeData(); 
        
        if(typeof window.renderGlobalMap === 'function') {
            window.renderGlobalMap();
        }
    });
};

window.filterListings = function() {
    const categoryFilter = document.getElementById('category-filter');
    const currentCategory = categoryFilter ? categoryFilter.value : '';

    if (currentCategory !== window.lastFetchedCategory) {
        window.lastFetchedCategory = currentCategory;
        window.triggerDatabaseFilter(currentCategory);
        return;
    }
    window.executeLocalFilters();
};

window.executeLocalFilters = function() {
    const searchInput = document.getElementById('search-input');
    const districtFilter = document.getElementById('district-filter');
    const sortFilter = document.getElementById('sort-filter');
    const minPriceFilter = document.getElementById('min-price-filter');
    const maxPriceFilter = document.getElementById('max-price-filter');

    const search = searchInput ? searchInput.value.toLowerCase() : '';
    const district = districtFilter ? districtFilter.value : '';
    const sort = sortFilter ? sortFilter.value : 'newest';
    const minPrice = minPriceFilter ? (Number(minPriceFilter.value) || 0) : 0;
    const maxPrice = maxPriceFilter ? (Number(maxPriceFilter.value) || Infinity) : Infinity;

    window.filteredListings = (window.listings || []).filter(item => {
        const matchesSearch = String(item.title || '').toLowerCase().includes(search) || String(item.desc || '').toLowerCase().includes(search);
        const matchesDistrict = district === "" || item.district === district;
        const matchesPrice = item.price >= minPrice && item.price <= maxPrice;
        // "Sadece Doğrulanmış Üreticiler" filtresi
        const matchesVerified = !window.verifiedOnlyFilter
            || (typeof window.isProducerVerified === 'function' && window.isProducerVerified(item.uid));
        return matchesSearch && matchesDistrict && matchesPrice && matchesVerified;
    });

    if (window.nearbyModeActive && window.userGeoLocation) {
        window.filteredListings.forEach(item => {
            item._distanceKm = (item.lat && item.lng)
                ? window.haversineKm(window.userGeoLocation.lat, window.userGeoLocation.lng, item.lat, item.lng)
                : null;
        });
        window.filteredListings.sort((a, b) => {
            if (a._distanceKm === null) return 1;
            if (b._distanceKm === null) return -1;
            return a._distanceKm - b._distanceKm;
        });
    } else if (sort === 'price-low') window.filteredListings.sort((a, b) => a.price - b.price);
    else if (sort === 'price-high') window.filteredListings.sort((a, b) => b.price - a.price);
    else if (sort === 'oldest') window.filteredListings.sort((a, b) => a.date - b.date);
    else window.filteredListings.sort((a, b) => b.date - a.date);

    window.currentPage = 1;
    renderListings();
    
    if(typeof window.renderGlobalMap === 'function') {
        window.renderGlobalMap();
    }
};

setTimeout(() => { window.filterListings(); }, 300);

window.handleLogout = async function() {
    try {
        await signOut(auth);
        window.showToast("Başarıyla çıkış yapıldı.", "success");
        if (typeof closeAccountModal === 'function') closeAccountModal();
        if (typeof closeDetailModal === 'function') closeDetailModal();
        if (typeof closeFormModal === 'function') closeFormModal();
    } catch(err) {
        window.showToast("Çıkış yapılamadı: " + err.message, "error");
    }
};

window.handleAuthSubmit = async function(e) {
    e.preventDefault();
    const mode = document.getElementById('auth-mode').value;
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const username = document.getElementById('auth-username').value.trim();
    const phone = document.getElementById('auth-phone').value.trim();
    const btn = document.getElementById('auth-submit-btn');

    btn.disabled = true;
    btn.innerText = "İşlem yapılıyor...";

    try {
       if (mode === 'login') {
            const userCredential = await signInWithEmailAndPassword(auth, email, password);
            
            if (!userCredential.user.emailVerified) {
                window.showToast("Lütfen e-postanıza gelen linke tıklayarak hesabınızı doğrulayın.", "warning");
                btn.disabled = false;
                btn.innerText = "Giriş Yap";
                
                let resendBtn = document.getElementById('resend-verification-btn');
                if (!resendBtn) {
                    resendBtn = document.createElement('button');
                    resendBtn.id = 'resend-verification-btn';
                    resendBtn.type = 'button';
                    resendBtn.className = 'w-full bg-lux-gold hover:bg-[#ad9868] text-lux-dark font-bold py-2.5 rounded-xl shadow transition text-xs mt-3';
                    const form = document.querySelector('#auth-modal form');
                    if(form) form.appendChild(resendBtn);
                }
                resendBtn.innerText = "Doğrulama Kodunu Tekrar Gönder";
                resendBtn.classList.remove('hidden');
                
                resendBtn.onclick = async () => {
                    resendBtn.disabled = true;
                    resendBtn.innerText = "Gönderiliyor...";
                    try {
                        await sendEmailVerification(userCredential.user);
                        window.showToast("Doğrulama e-postası başarıyla gönderildi! Lütfen gereksiz/spam kutunuzu da kontrol edin.", "success");
                        resendBtn.classList.add('hidden');
                    } catch(err) {
                        if(err.code === 'auth/too-many-requests') {
                            window.showToast("Çok fazla istek yaptınız. Lütfen biraz bekleyip tekrar deneyin.", "error");
                        } else {
                            window.showToast("E-posta gönderilemedi: " + err.message, "error");
                        }
                    } finally {
                        resendBtn.disabled = false;
                        resendBtn.innerText = "Doğrulama Kodunu Tekrar Gönder";
                        await signOut(auth);
                    }
                };
                return; 
            }

            window.showToast("Giriş başarılı, yönlendiriliyorsunuz...", "success");
            const resendBtn = document.getElementById('resend-verification-btn');
            if (resendBtn) resendBtn.classList.add('hidden');
            closeAuthModal();
        } else {
            const termsBox = document.getElementById('auth-terms');
            if (termsBox && !termsBox.checked) {
                window.showToast("Kayıt olmak için Kullanım Koşulları'nı kabul etmeniz gerekiyor.", "warning");
                throw new Error("UI_VALIDATION");
            }
            if (!username) {
                window.showToast("Lütfen bir kullanıcı adı belirleyin.", "error");
                throw new Error("UI_VALIDATION");
            }
            if (password.length < 6) {
                window.showToast("Şifreniz en az 6 karakter olmalıdır.", "error");
                throw new Error("UI_VALIDATION");
            }
            
            const cleanPhone = phone.replace(/[^0-9]/g, '');
            if (!cleanPhone || cleanPhone.length < 10) {
                window.showToast("Lütfen geçerli bir telefon numarası girin (Örn: 5554443322).", "error");
                throw new Error("UI_VALIDATION");
            }

            const usernameKey = window.sanitizeUsernameKey(username);
            let isUsernameTaken = false;
            
            try {
                const usernameSnap = await get(ref(db, 'usernames/' + usernameKey));
                isUsernameTaken = usernameSnap.exists();
            } catch (checkErr) {
                console.warn("Veritabanı Okuma Kuralları kısıtlı olabilir, kullanıcı adı kontrolü atlandı.");
            }

            if (isUsernameTaken) {
                window.showToast("❌ Bu kullanıcı adı başkası tarafından alınmış!", "error");
                throw new Error("UI_VALIDATION");
            }

            const res = await createUserWithEmailAndPassword(auth, email, password);
            
            try {
                await sendEmailVerification(res.user);
            } catch (emailErr) {}

            try { await updateProfile(res.user, { displayName: username }); } catch(e) {}
            
            try {
                await update(ref(db, 'users/' + res.user.uid), {
                    username: username,
                    phone: phone,
                    email: email,
                    joinedAt: Date.now()
                });
                await update(ref(db, 'publicProfiles/' + res.user.uid), {
                    username: username,
                    joinedAt: Date.now()
                });
                await update(ref(db, 'usernames/' + usernameKey), { uid: res.user.uid });
            } catch (dbErr) {
                window.showToast("Kayıt başarılı ancak Firebase kuralları veri kaydını engelledi.", "warning");
            }

            await signOut(auth);
            window.bumpCounter('kayit');
            window.track('sign_up', { method: 'email' });
            window.showToast("Kayıt tamamlandı! Lütfen e-postanıza gelen linke tıklayarak hesabınızı doğrulayın.", "success");
            toggleAuthMode();
        }
    } catch (err) {
        if (err.message === "UI_VALIDATION") {
        } else if (err.code === 'auth/email-already-in-use') {
            window.showToast("Bu e-posta adresi zaten kayıtlı!", "error");
        } else if (err.code === 'auth/invalid-email') {
            window.showToast("Lütfen geçerli bir e-posta adresi yazın.", "error");
        } else if (err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential') {
            window.showToast("E-posta adresiniz veya şifreniz hatalı.", "error");
        } else {
            window.showToast("Bir hata oluştu: " + err.message, "error");
        }
    } finally {
        btn.disabled = false;
        btn.innerText = mode === 'login' ? "Giriş Yap" : "Kayıt Ol";
    }
};

window.handleForgotPassword = async function(e) {
    if (e && typeof e.preventDefault === 'function') {
        e.preventDefault();
    }
    
    const emailInput = document.getElementById('auth-email');
    const email = emailInput ? emailInput.value.trim() : '';
    
    if (!email) {
        window.showToast("Lütfen e-posta alanına kayıtlı adresinizi yazın.", "warning");
        return;
    }

    try {
        window.showToast("İstek gönderiliyor, lütfen bekleyin...", "warning");
        await sendPasswordResetEmail(auth, email);
        window.showToast("Şifre sıfırlama bağlantısı gönderildi! (Gereksiz/Spam kutusunu da kontrol edin)", "success");
    } catch(err) {
        console.error("Sıfırlama Hatası Detayı:", err);
        if (err.code === 'auth/user-not-found') {
            window.showToast("Bu e-posta adresiyle kayıtlı bir hesap bulunamadı.", "error");
        } else if (err.code === 'auth/invalid-email') {
            window.showToast("Geçersiz bir e-posta formatı girdiniz.", "error");
        } else {
            window.showToast("Bir hata oluştu: " + err.message, "error");
        }
    }
};

window.togglePasswordVisibility = function(inputId, iconId) {
    const input = document.getElementById(inputId);
    const icon = document.getElementById(iconId);
    if (!input || !icon) return;
    if (input.type === "password") {
        input.type = "text";
        icon.classList.remove("fa-eye");
        icon.classList.add("fa-eye-slash");
    } else {
        input.type = "password";
        icon.classList.remove("fa-eye-slash");
        icon.classList.add("fa-eye");
    }
};

window.toggleFavorite = async function(id) {
    if (!window.currentUser) {
        window.showToast("Favorilere eklemek için giriş yapmalısınız.", "warning");
        openAuthModal('login');
        return;
    }

    const favRef = ref(db, `users/${window.currentUser.uid}/favorites/${id}`);
    if (window.userExtraData.favorites && window.userExtraData.favorites[id]) {
        await remove(favRef);
        delete window.userExtraData.favorites[id];
        window.showToast("İlan favorilerinizden çıkarıldı.", "success");
    } else {
        await update(ref(db, `users/${window.currentUser.uid}/favorites`), { [id]: true });
        if(!window.userExtraData.favorites) window.userExtraData.favorites = {};
        window.userExtraData.favorites[id] = true;
        window.showToast("İlan favorilerinize eklendi!", "success");
    }
    renderListings();
    updateFavBtnStyle(id);
};

window.submitPriceOffer = async function() {
    if (!window.currentUser) {
        window.showToast("Teklif vermek/İletişime geçmek için giriş yapmalısınız.", "warning");
        openAuthModal('login');
        return;
    }
    const price = document.getElementById('offer-price-input').value;
    const note = document.getElementById('offer-note-input').value;

    if (!price) {
        window.showToast("Lütfen bir teklif veya bütçe tutarı girin.", "warning");
        return;
    }

    const item = window.listings.find(l => l.id === window.activeListingId);
    if (!item) return;

    if (item.uid === window.currentUser.uid) {
        window.showToast("Kendi ilanınıza teklif gönderemezsiniz.", "error");
        return;
    }

    try {
        await push(ref(db, 'offers'), {
            listingId: item.id,
            listingTitle: item.title,
            sellerUid: item.uid,
            buyerUid: window.currentUser.uid,
            buyerName: window.userExtraData.username || window.currentUser.displayName || window.currentUser.email,
            buyerPhone: window.userExtraData.phone || 'Belirtilmedi',
            offeredPrice: price,
            note: note,
            status: 'Beklemede',
            date: Date.now()
        });
        window.showToast("İletişim/Teklif talebiniz başarıyla iletildi!", "success");
        document.getElementById('offer-price-input').value = '';
        document.getElementById('offer-note-input').value = '';
    } catch (err) {
        window.showToast("Talep iletilemedi: " + err.message, "error");
    }
};

window.handleFormSubmit = async function(e) {
    e.preventDefault();
    if (!window.currentUser) {
        window.showToast("İlan vermek için giriş yapmalısınız.", "warning");
        return;
    }

    const editId = document.getElementById('edit-listing-id').value;
    let existingItem = null;
    if (editId) {
        existingItem = window.findListing(editId);
        if (!existingItem || existingItem.uid !== window.currentUser.uid) {
            window.showToast("Bu ilanı düzenleme yetkiniz yok.", "error");
            return;
        }
    }

    /* ANONİM İLAN ENGELİ — gerçek ad soyad ve mahalle / köy zorunludur */
    const sellerEl = document.getElementById('form-seller');
    const nameCheck = window.validateRealName(sellerEl ? sellerEl.value : '');
    if (!nameCheck.ok) {
        window.showToast(nameCheck.message, "warning");
        if (sellerEl) { sellerEl.focus(); }
        return;
    }
    if (sellerEl) sellerEl.value = nameCheck.value;

    const formPhoneDigits = String(document.getElementById('form-phone').value || '').replace(/[^0-9]/g, '');
    if (formPhoneDigits.length < 10 || formPhoneDigits.length > 12) {
        window.showToast("Lütfen geçerli bir WhatsApp numarası girin (örn: 05XX XXX XX XX).", "warning");
        document.getElementById('form-phone').focus();
        return;
    }

    const neighborhoodEl = document.getElementById('form-neighborhood');
    const neighborhoodCheck = window.validateNeighborhood(neighborhoodEl ? neighborhoodEl.value : '');
    if (!neighborhoodCheck.ok) {
        window.showToast(neighborhoodCheck.message, "warning");
        if (neighborhoodEl) { neighborhoodEl.focus(); }
        return;
    }
    if (neighborhoodEl) neighborhoodEl.value = neighborhoodCheck.value;

    const submitBtn = document.getElementById('submit-btn');
    submitBtn.disabled = true;
    submitBtn.innerText = "İlan kaydediliyor...";

    try {
        let imageUrl = document.getElementById('form-image').value;
        let thumbUrl = existingItem ? (existingItem.thumb || null) : null;
        let hasFullImage = existingItem ? !!existingItem.hasFullImage : false;
        let fullData = null, dropFullNode = false, replacedUrls = [];
        const fileInput = document.getElementById('form-file');
        const listingId = editId || push(ref(db, 'listings')).key;   // anahtar önceden alınır, fotoğraf yolu buna bağlı

        if (fileInput.files && fileInput.files[0]) {
            const file = fileInput.files[0];
            if (file.size / (1024 * 1024) > window.MAX_IMAGE_SIZE_MB) {
                throw new Error(`Görsel çok büyük. Maksimum ${window.MAX_IMAGE_SIZE_MB}MB olmalıdır.`);
            }
            const photo = await window.storeListingPhoto(file, window.currentUser.uid, listingId);
            if (existingItem) replacedUrls = [existingItem.image, existingItem.thumb];
            imageUrl = photo.image;
            thumbUrl = photo.thumb;
            if (photo.fullData) { fullData = photo.fullData; hasFullImage = true; }
            else { dropFullNode = hasFullImage; hasFullImage = false; }
        }

        const category = document.getElementById('form-category').value;
        const newPrice = Number(document.getElementById('form-price').value);
        
        const lTypeEl = document.getElementById('form-listing-type');
        const listingType = lTypeEl ? lTypeEl.value : 'tarim';
        
        const customEl = document.getElementById('form-customizable');
        const isCustomizable = customEl ? customEl.checked : false;

        let priceHistory = existingItem ? (existingItem.priceHistory || []) : [];
        if (existingItem && existingItem.price !== newPrice) {
            priceHistory.push({ price: existingItem.price, date: Date.now() });
        }

        const isOutside = !!window.locationOutsideHatay;

        const listingData = {
            uid: window.currentUser.uid,
            title: document.getElementById('form-title').value,
            category: category,
            listingType: listingType,          
            isCustomizable: isCustomizable,    
            harvestDate: document.getElementById('form-harvest-date') ? document.getElementById('form-harvest-date').value : null,
            producerStory: document.getElementById('form-producer-story') ? (document.getElementById('form-producer-story').value.trim() || null) : null,
            videoUrl: document.getElementById('form-video-url') ? (document.getElementById('form-video-url').value.trim() || null) : null,
            acceptsSubscription: document.getElementById('form-accepts-subscription') ? document.getElementById('form-accepts-subscription').checked : false,
            district: document.getElementById('form-district').value,
            neighborhood: neighborhoodCheck.value,
            address: document.getElementById('form-address').value || null,
            outsideHatay: isOutside,
            realProvince: isOutside ? window.locationOutsideHatay.province : null,
            realDistrict: isOutside ? window.locationOutsideHatay.district : null,
            lat: Number(document.getElementById('form-lat').value) || null,
            lng: Number(document.getElementById('form-lng').value) || null,
            price: newPrice,
            priceHistory: priceHistory,
            unit: document.getElementById('form-unit').value || 'KG',
            seller: nameCheck.value,
            phone: document.getElementById('form-phone').value,
            desc: document.getElementById('form-desc').value,
            businessType: document.getElementById('form-business-type').value,
            minOrderQty: document.getElementById('form-business-type').value === 'Toptancı'
                ? (document.getElementById('form-min-order').value || null)
                : null,
            image: (imageUrl && window.hasRealImage({ image: imageUrl })) ? imageUrl : null,
            thumb: thumbUrl || null,
            hasFullImage: hasFullImage || null,
            isUrgent: document.getElementById('form-urgent').checked,
            isDiscount: document.getElementById('form-discount').checked,
            date: existingItem ? existingItem.date : Date.now()
        };

        await update(ref(db, 'listings/' + listingId), listingData);
        if (fullData) {
            await update(ref(db, 'listingImages/' + listingId), { uid: window.currentUser.uid, data: fullData });
            delete window.fullImageCache[listingId];
        } else if (dropFullNode) {
            try { await remove(ref(db, 'listingImages/' + listingId)); } catch (e) {}
        }
        window.showToast(editId ? 'İlan başarıyla güncellendi!' : 'İlanınız yayına alındı!', "success");
        if (!editId && typeof window.clearListingDraft === 'function') window.clearListingDraft();
        if (!editId) { window.bumpCounter('ilan'); window.track('listing_create', { category: category }); }
        if (replacedUrls.length) window.deleteStoredImages(replacedUrls);
        closeFormModal();
        closeDetailModal();
    } catch (err) {
        console.warn('İlan kaydedilemedi:', err);
        window.showToast('İlan kaydedilemedi. İnternet bağlantınızı ve formdaki bilgileri kontrol edip tekrar deneyin; doldurduğunuz bilgiler duruyor.', "error");
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerText = "İlanı Kaydet";
    }
};

window.updateAccountDetails = async function() {
    if (!window.currentUser) return;
    const newUsername = document.getElementById('update-username').value.trim();
    const newPhone = document.getElementById('update-phone').value.trim();
    const newPass = document.getElementById('update-new-password').value;
    const currentPass = document.getElementById('update-current-password').value;
    const btn = document.getElementById('update-acc-btn');
    
    const avatarInputEl = document.getElementById('update-avatar-base64');
    const newAvatar = avatarInputEl ? avatarInputEl.value : '';

    if (!currentPass) {
        window.showToast("Lütfen mevcut şifrenizi girin.", "warning");
        return;
    }

    btn.disabled = true;
    btn.innerText = "Güncelleniyor...";

    try {
        const credential = EmailAuthProvider.credential(window.currentUser.email, currentPass);
        await window.reauthenticateWithCredential(window.currentUser, credential);

        if (newUsername !== window.userExtraData.username) {
            const newUsernameKey = window.sanitizeUsernameKey(newUsername);
            const oldUsernameKey = window.sanitizeUsernameKey(window.userExtraData.username);
            
            const usernameSnap = newUsernameKey === oldUsernameKey ? null : await get(ref(db, 'usernames/' + newUsernameKey));
            if (usernameSnap && usernameSnap.exists() && (usernameSnap.val() || {}).uid !== window.currentUser.uid) {
                window.showToast("❌ Bu kullanıcı adı başkası tarafından alınmış!", "error");
                btn.disabled = false;
                btn.innerText = "Değişiklikleri Kaydet";
                return;
            }
            
            if (newUsernameKey !== oldUsernameKey) {
                await update(ref(db, 'usernames/' + newUsernameKey), { uid: window.currentUser.uid });
                if (window.userExtraData.username) {
                    await remove(ref(db, 'usernames/' + oldUsernameKey));
                }
            }
        }

        let userUpdatePayload = {
            username: newUsername,
            phone: newPhone
        };
        let publicProfilePayload = {
            username: newUsername
        };

        if (newAvatar) {
            userUpdatePayload.avatar = newAvatar;
            publicProfilePayload.avatar = newAvatar;
        }

        await update(ref(db, 'users/' + window.currentUser.uid), userUpdatePayload);
        await update(ref(db, 'publicProfiles/' + window.currentUser.uid), publicProfilePayload);
        await updateProfile(window.currentUser, { displayName: newUsername });

        if (newPass.trim() !== "") {
            if (newPass.length < 6) {
                window.showToast("Yeni şifre en az 6 karakter olmalıdır.", "error");
                btn.disabled = false;
                btn.innerText = "Değişiklikleri Kaydet";
                return;
            }
            await updatePassword(window.currentUser, newPass);
            window.showToast("Şifreniz ve profiliniz güncellendi!", "success");
        } else {
            window.showToast("Profil bilgileriniz başarıyla güncellendi!", "success");
        }

        window.userExtraData.username = newUsername;
        window.userExtraData.phone = newPhone;
        if (newAvatar) {
            window.userExtraData.avatar = newAvatar;
        }
        
        document.getElementById('update-current-password').value = '';
        document.getElementById('update-new-password').value = '';
        closeAccountModal();
    } catch (err) {
        window.showToast("Hata: Mevcut şifreniz yanlış veya işlem başarısız.", "error");
    } finally {
        btn.disabled = false;
        btn.innerText = "Değişiklikleri Kaydet";
    }
};

window.deleteUserAccount = async function() {
    if (!window.currentUser) return;
    const confirmDelete = confirm("⚠️ DİKKAT: Hesabınızı kalıcı olarak kapatmak istediğinizden emin misiniz? Bu işlem geri alınamaz ve tüm verileriniz silinir.");
    if (!confirmDelete) return;

    const password = prompt("Hesabınızı silmek için lütfen mevcut şifrenizi girin:");
    if (!password) return;

    try {
        const credential = EmailAuthProvider.credential(window.currentUser.email, password);
        await window.reauthenticateWithCredential(window.currentUser, credential);

        // Yalnızca ekrandaki son ilanlar değil, kullanıcının bütün ilanları silinir
        const mySnap = await get(query(ref(db, 'listings'), orderByChild('uid'), equalTo(window.currentUser.uid)));
        for (const [listingId, listing] of Object.entries(mySnap.val() || {})) {
            try {
                await remove(ref(db, 'listings/' + listingId));
                await window.deleteListingPhotos(listingId, listing);
            } catch(e) {}
        }

        // Alım talepleri, başlatılan toplu alımlar ve doğrulama başvurusu da silinir (KVKK metnindeki taahhüt)
        try {
            const brSnap = await get(query(ref(db, 'buyRequests'), orderByChild('uid'), equalTo(window.currentUser.uid)));
            for (const brId of Object.keys(brSnap.val() || {})) { try { await remove(ref(db, 'buyRequests/' + brId)); } catch (e) {} }
            const gbSnap = await get(query(ref(db, 'groupBuys'), orderByChild('creatorUid'), equalTo(window.currentUser.uid)));
            for (const gbId of Object.keys(gbSnap.val() || {})) { try { await remove(ref(db, 'groupBuys/' + gbId)); } catch (e) {} }
            await remove(ref(db, 'verifications/' + window.currentUser.uid));
            await remove(ref(db, 'notifications/' + window.currentUser.uid));
        } catch (e) { console.warn('Ek kayıtlar silinemedi:', e); }

        try {
            const usernameKey = window.sanitizeUsernameKey(window.userExtraData.username);
            await remove(ref(db, 'usernames/' + usernameKey));
            await remove(ref(db, 'publicProfiles/' + window.currentUser.uid));
        } catch(e) {}

        await remove(ref(db, 'users/' + window.currentUser.uid));
        await deleteUser(window.currentUser);

        window.showToast("Hesabınız kalıcı olarak silindi.", "success");
        closeAccountModal();
    } catch (err) {
        window.showToast("Şifre yanlış veya işlem gerçekleştirilemedi.", "error");
    }
};

window.deleteCurrentListing = async function(id) {
    const targetId = id || window.activeListingId;
    if (!targetId || !window.currentUser) return;

    const target = window.findListing(targetId);
    if (window.extraListings) delete window.extraListings[targetId];
    if (!target || target.uid !== window.currentUser.uid) {
        window.showToast("Bu ilanı silme yetkiniz yok.", "error");
        return;
    }

    if (confirm("Bu ilanı silmek istediğinizden emin misiniz?")) {
        try {
            await remove(ref(db, 'listings/' + targetId));
            window.deleteListingPhotos(targetId, target);
            window.showToast("İlan silindi.", "success");
            closeDetailModal();
            closeAccountModal();
        } catch (err) {
            window.showToast("Silinemedi: " + err.message, "error");
        }
    }
};

window.loadSellerProfileBox = async function(sellerUid) {
    const joinedEl = document.getElementById('detail-seller-joined');
    const ratingEl = document.getElementById('detail-seller-rating');
    const rateBox = document.getElementById('rate-seller-box');
    const starsEl = document.getElementById('rate-seller-stars');

    if (!joinedEl || !ratingEl) return;

    joinedEl.innerText = "Üyelik bilgisi yükleniyor...";
    ratingEl.innerText = "☆☆☆☆☆";
    if (rateBox) rateBox.classList.add('hidden');
    if (starsEl) starsEl.innerHTML = '';

    const listingCount = (window.listings || []).filter(l => l.uid === sellerUid).length;

    try {
        const profileSnap = await get(ref(db, 'publicProfiles/' + sellerUid));
        let joinedText = '';
        if (profileSnap.exists() && profileSnap.val().joinedAt) {
            const d = new Date(profileSnap.val().joinedAt);
            joinedText = `Üye: ${d.toLocaleDateString('tr-TR', { year:'numeric', month:'long' })} · `;
        }
        joinedEl.innerText = `${joinedText}${listingCount} ilan`;
    } catch (err) {
        joinedEl.innerText = `${listingCount} ilan`;
    }

    try {
        const ratingsSnap = await get(ref(db, 'ratings/' + sellerUid));
        const ratingsData = ratingsSnap.val() || {};
        const ratingsArray = Object.values(ratingsData);
        const sellerRoleRatings = ratingsArray.filter(r => (r.role || 'seller') !== 'buyer');
        const verifiedCount = ratingsArray.filter(r => r.verified).length;
        const scores = sellerRoleRatings.map(r => r.score).filter(s => typeof s === 'number');
        const avg = scores.length ? (scores.reduce((a,b) => a+b, 0) / scores.length) : 0;
        const roundedStars = Math.round(avg);
        ratingEl.innerText = scores.length
            ? `${'★'.repeat(roundedStars)}${'☆'.repeat(5 - roundedStars)} ${avg.toFixed(1)} (${scores.length})${verifiedCount ? ' · ✅' + verifiedCount : ''}`
            : 'Henüz değerlendirme yok';

        if (window.currentUser && window.currentUser.uid !== sellerUid && rateBox) {
            rateBox.classList.remove('hidden');
            const myRatingData = ratingsData[window.currentUser.uid] || {};
            const myRating = myRatingData.score || 0;
            const myBadges = myRatingData.badges || [];

            starsEl.innerHTML = '';
            
            const starContainer = document.createElement('div');
            starContainer.className = "flex space-x-1 mb-2";
            let currentSelectedScore = myRating;

            for (let i = 1; i <= 5; i++) {
                const star = document.createElement('span');
                star.innerText = i <= myRating ? '★' : '☆';
                star.style.color = i <= myRating ? '#bca879' : '#c7c7c7';
                star.style.cursor = 'pointer';
                star.style.fontSize = '20px';
                star.onclick = () => {
                    currentSelectedScore = i;
                    Array.from(starContainer.children).forEach((s, idx) => {
                        s.innerText = idx < currentSelectedScore ? '★' : '☆';
                        s.style.color = idx < currentSelectedScore ? '#bca879' : '#c7c7c7';
                    });
                };
                starContainer.appendChild(star);
            }
            starsEl.appendChild(starContainer);

            const badgesContainer = document.createElement('div');
            badgesContainer.className = "flex flex-wrap gap-1.5 my-2";
            const selectedBadges = new Set(myBadges);
            
            window.AVAILABLE_REVIEW_BADGES.forEach(badge => {
                const badgeEl = document.createElement('span');
                badgeEl.innerText = badge;
                const isSelected = selectedBadges.has(badge);
                badgeEl.className = `cursor-pointer text-[10px] px-2 py-1 rounded-full border transition-all ${isSelected ? 'bg-lux-dark text-lux-gold border-lux-gold font-bold' : 'bg-lux-bg hover:bg-gray-200 text-lux-dark border-lux-olive font-medium'}`;
                
                badgeEl.onclick = () => {
                    if (selectedBadges.has(badge)) {
                        selectedBadges.delete(badge);
                        badgeEl.className = "cursor-pointer text-[10px] px-2 py-1 rounded-full border transition-all bg-lux-bg hover:bg-gray-200 text-lux-dark border-lux-olive font-medium";
                    } else {
                        selectedBadges.add(badge);
                        badgeEl.className = "cursor-pointer text-[10px] px-2 py-1 rounded-full border transition-all bg-lux-dark text-lux-gold border-lux-gold font-bold";
                    }
                };
                badgesContainer.appendChild(badgeEl);
            });
            starsEl.appendChild(badgesContainer);

            const submitBtn = document.createElement('button');
            submitBtn.innerText = "Puanla & Gönder";
            submitBtn.className = "bg-lux-gold text-lux-dark font-bold text-xs px-3 py-1.5 rounded-lg w-full hover:bg-yellow-500 transition shadow-sm mt-1";
            submitBtn.onclick = () => {
                if(currentSelectedScore === 0) {
                    window.showToast("Lütfen önce bir yıldız seçin.", "warning");
                    return;
                }
                window.submitRating(sellerUid, currentSelectedScore, Array.from(selectedBadges));
            };
            starsEl.appendChild(submitBtn);
        }
    } catch (err) {
        ratingEl.innerText = 'Puanlar yüklenemedi';
    }
};

window.submitRating = async function(sellerUid, score, badges = []) {
    if (!window.currentUser) {
        window.showToast("Değerlendirme yapmak için giriş yapmalısınız.", "warning");
        openAuthModal('login');
        return;
    }
    if (window.currentUser.uid === sellerUid) {
        window.showToast("Kendi ilanınıza puan veremezsiniz.", "error");
        return;
    }
    try {
        await update(ref(db, `ratings/${sellerUid}/${window.currentUser.uid}`), {
            score: score,
            badges: badges,
            date: Date.now()
        });
        window.showToast("Değerlendirme başarıyla kaydedildi!", "success");
        window.loadSellerProfileBox(sellerUid);
        const sellerModal = document.getElementById('seller-profile-modal');
        if (sellerModal && !sellerModal.classList.contains('hidden')) {
            window.openSellerProfileModal(sellerUid);
        }
    } catch (err) {
        window.showToast("Değerlendirme kaydedilemedi.", "error");
    }
};

window.openSellerProfileModal = async function(sellerUid) {
    if (!sellerUid) return;

    const nameEl = document.getElementById('seller-profile-name');
    const avatarTextEl = document.getElementById('seller-profile-avatar-text');
    const avatarImgEl = document.getElementById('seller-profile-avatar-img');
    const joinedEl = document.getElementById('seller-profile-joined');
    const ratingEl = document.getElementById('seller-profile-rating');
    const countEl = document.getElementById('seller-profile-count');
    const listingsEl = document.getElementById('seller-profile-listings');
    const badgesDOM = document.getElementById('seller-profile-badges');

    const sellerListings = (window.listings || []).filter(l => l.uid === sellerUid).sort((a,b) => b.date - a.date);
    const displayName = sellerListings.length ? sellerListings[0].seller : 'Satıcı/Hizmet Veren';

    nameEl.innerText = displayName;
    if(avatarTextEl) {
        avatarTextEl.innerText = (displayName || 'U').charAt(0).toUpperCase();
        avatarTextEl.classList.remove('hidden');
    }
    if(avatarImgEl) {
        avatarImgEl.classList.add('hidden');
        avatarImgEl.src = '';
    }
    
    joinedEl.innerText = "Üyelik bilgisi yükleniyor...";
    ratingEl.innerText = "☆☆☆☆☆";
    countEl.innerText = `${sellerListings.length} ilan`;
    listingsEl.innerHTML = '';
    if(badgesDOM) badgesDOM.innerHTML = '';

    document.getElementById('seller-profile-modal').classList.remove('hidden');
    if (typeof window.renderSellerRoleStats === 'function') window.renderSellerRoleStats(sellerUid);

    const spVerif = document.getElementById('seller-profile-verified');
    if (spVerif && typeof window.getVerifiedFullBadge === 'function') {
        spVerif.innerHTML = window.getVerifiedFullBadge(sellerUid, true);
    }

    try {
        const profileSnap = await get(ref(db, 'publicProfiles/' + sellerUid));
        if (profileSnap.exists()) {
            const pData = profileSnap.val();
            
            if (pData.joinedAt) {
                const d = new Date(pData.joinedAt);
                const now = Date.now();
                const years = Math.floor((now - pData.joinedAt) / (365 * 24 * 60 * 60 * 1000));
                const sinceText = years >= 1 ? `${years} yıldır üye` : `${d.toLocaleDateString('tr-TR', { year:'numeric', month:'long' })} tarihinden beri üye`;
                joinedEl.innerText = sinceText;
            } else {
                joinedEl.innerText = "Üyelik tarihi bilinmiyor";
            }
            
            if (pData.avatar && avatarImgEl && avatarTextEl) {
                avatarImgEl.src = pData.avatar;
                avatarImgEl.classList.remove('hidden');
                avatarTextEl.classList.add('hidden');
            }
        } else {
            joinedEl.innerText = "Üyelik tarihi bilinmiyor";
        }
    } catch (err) {
        joinedEl.innerText = "Üyelik tarihi bilinmiyor";
    }

    try {
        const ratingsSnap = await get(ref(db, 'ratings/' + sellerUid));
        const ratingsData = ratingsSnap.val() || {};
        const ratingsArray = Object.values(ratingsData);
        
        const scores = ratingsArray.filter(r => (r.role || 'seller') !== 'buyer').map(r => r.score).filter(s => typeof s === 'number');
        const avg = scores.length ? (scores.reduce((a,b) => a+b, 0) / scores.length) : 0;
        const roundedStars = Math.round(avg);
        ratingEl.innerText = scores.length
            ? `${'★'.repeat(roundedStars)}${'☆'.repeat(5 - roundedStars)} ${avg.toFixed(1)} (${scores.length})`
            : 'Henüz değerlendirme yok';
            
        const badgeCounts = {};
        ratingsArray.forEach(r => {
            if (r.badges && Array.isArray(r.badges)) {
                r.badges.forEach(b => {
                    badgeCounts[b] = (badgeCounts[b] || 0) + 1;
                });
            }
        });
        
        if (badgesDOM) {
            const sortedBadges = Object.entries(badgeCounts).sort((a,b) => b[1] - a[1]);
            if (sortedBadges.length > 0) {
                sortedBadges.forEach(([badgeName, count]) => {
                    const bSpan = document.createElement('span');
                    bSpan.className = "bg-lux-dark text-lux-gold text-[10px] font-bold px-2.5 py-1 rounded-full mr-1.5 mb-1.5 inline-flex items-center border border-lux-gold shadow-sm";
                    bSpan.innerHTML = `${escapeHtml(badgeName)} <span class="bg-lux-gold text-lux-dark rounded-full px-1.5 py-0.5 text-[9px] ml-1.5 font-extrabold">${escapeHtml(String(count))}</span>`;
                    badgesDOM.appendChild(bSpan);
                });
            }
        }
    } catch (err) {
        ratingEl.innerText = 'Puanlar yüklenemedi';
    }

    if (sellerListings.length === 0) {
        listingsEl.innerHTML = `<p class="text-xs text-gray-400 italic">Kullanıcının aktif ilanı yok.</p>`;
    } else {
        sellerListings.forEach(item => {
            const row = document.createElement('div');
            row.className = "flex justify-between items-center bg-lux-bg/40 p-2.5 rounded-xl border border-gray-200/60 text-xs cursor-pointer hover:bg-lux-sage/20 transition";
            row.onclick = () => { closeSellerProfileModal(); openDetailModal(item.id); };
            row.innerHTML = `
                <div class="flex items-center gap-2 min-w-0">
                    <img src="${escapeHtml(window.listingThumb(item))}" loading="lazy" class="w-10 h-10 rounded-lg object-cover shrink-0">
                    <div class="min-w-0">
                        <span class="font-bold text-lux-dark block line-clamp-1">${escapeHtml(item.title)}</span>
                        <span class="text-[10px] text-gray-500">${item.price} TL · ${escapeHtml(item.outsideHatay ? (item.realDistrict || item.realProvince || 'Hatay dışı') : item.district)}</span>
                    </div>
                </div>
            `;
            listingsEl.appendChild(row);
        });
    }
};

function closeSellerProfileModal() { document.getElementById('seller-profile-modal').classList.add('hidden'); }

window.loadIncomingOffers = async function() {
    const container = document.getElementById('tab-content-offers');
    container.innerHTML = '<p class="text-xs text-gray-400">Yükleniyor...</p>';

    try {
        const incomingQuery = query(ref(db, 'offers'), orderByChild('sellerUid'), equalTo(window.currentUser.uid));
        const outgoingQuery = query(ref(db, 'offers'), orderByChild('buyerUid'), equalTo(window.currentUser.uid));
        
        let incomingData = {};
        let outgoingData = {};
        let offersLoadFailed = false;
        try {
            const [inSnap, outSnap] = await Promise.all([get(incomingQuery), get(outgoingQuery)]);
            incomingData = inSnap.val() || {};
            outgoingData = outSnap.val() || {};
        } catch (offerErr) {
            // Teklifler yüklenemese bile favori/hasat bildirimleri gösterilmeye devam etsin
            offersLoadFailed = true;
            console.warn('Teklifler yüklenemedi:', offerErr);
        }

        const incomingOffers = Object.keys(incomingData).map(k => ({id: k, type: 'incoming', ...incomingData[k]}));
        // Sonucu yeni gelen teklif listenin üstüne çıksın diye karar zamanı da sıralamaya katılır
        const outgoingOffers = Object.keys(outgoingData).map(k => ({id: k, type: 'outgoing', ...outgoingData[k],
            date: Math.max(Number(outgoingData[k].date) || 0, Number(outgoingData[k].statusAt) || 0)}));

        // FAVORİ FİYAT DEĞİŞİKLİĞİ BİLDİRİMLERİ (tek kaynak: window.getPriceAlerts)
        const priceAlerts = (typeof window.getPriceAlerts === 'function') ? window.getPriceAlerts() : [];

        // Fiyat değişim bildirimleri ve teklifleri tarihe göre birleştir ve sırala
        const harvestNotifs = (typeof window.getHarvestNotifications === 'function') ? window.getHarvestNotifications() : [];

        // Fiyat değişim, hasat bildirimleri ve teklifleri tarihe göre birleştir ve sırala
        const systemNotifs = (window.systemNotifs || []).map(n => ({...n, kind: n.type, type: 'system', date: Number(n.date) || 0}));
        const allOffers = [...incomingOffers, ...outgoingOffers, ...priceAlerts, ...harvestNotifs, ...systemNotifs].sort((a,b) => b.date - a.date);

        container.innerHTML = '';

        if (offersLoadFailed) {
            container.innerHTML = `<p class="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-lg p-2 mb-2"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Teklif kutunuz şu anda yüklenemedi; aşağıda yalnızca bildirimleriniz gösteriliyor.</p>`;
        }

        if (allOffers.length === 0) {
            container.innerHTML += `<p class="text-xs text-gray-400 italic">Henüz aldığınız, gönderdiğiniz teklif ya da favori/hasat bildiriminiz bulunmuyor.</p>`;
            return;
        }

        allOffers.forEach(o => {
            const div = document.createElement('div');
            
            if (o.type === 'price_alert') {
                // FİYAT BİLDİRİM KARTI
                div.className = "bg-blue-50 p-3 rounded-xl border border-blue-200 text-xs space-y-2 mb-2";
                const trendColor = o.isDrop ? "text-emerald-600" : "text-red-600";
                const trendIcon = o.isDrop ? "fa-arrow-trend-down" : "fa-arrow-trend-up";
                const trendBg = o.isDrop ? "bg-emerald-100" : "bg-red-100";
                
                div.innerHTML = `
                    <div class="flex justify-between items-center font-bold text-blue-900 border-b border-blue-200/50 pb-1 mb-1">
                        <span class="text-[10px] bg-blue-200 text-blue-800 px-1.5 py-0.5 rounded"><i class="fa-solid fa-star text-amber-500 mr-1"></i> FAVORİ BİLDİRİMİ</span>
                        <span class="${trendColor}"><i class="fa-solid ${trendIcon}"></i> ${window.escapeHtml(String(o.newPrice))} TL</span>
                    </div>
                    <p class="font-bold cursor-pointer hover:text-blue-700" onclick="closeAccountModal(); openDetailModal('${window.escapeHtml(o.listingId)}')">📌 ${window.escapeHtml(o.listingTitle)} <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i></p>
                    <div class="flex justify-between items-center mt-2">
                        <span class="text-[10px] font-semibold px-2 py-0.5 rounded ${trendBg} ${trendColor}">
                            Eski: ${o.oldPrice} TL ➔ Yeni: ${o.newPrice} TL
                        </span>
                        <button onclick="closeAccountModal(); openDetailModal('${window.escapeHtml(o.listingId)}')" class="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded text-[10px] font-bold shadow-sm transition">İlanı İncele</button>
                    </div>
                `;
            } else if (o.type === 'system') {
                // YÖNETİM BİLDİRİM KARTI (şikâyet / sorun bildirimi sonucu)
                div.className = "bg-indigo-50 p-3 rounded-xl border border-indigo-200 text-xs space-y-1 mb-2";
                div.innerHTML = `
                    <div class="flex justify-between items-center font-bold text-indigo-900 border-b border-indigo-200/50 pb-1 mb-1">
                        <span class="text-[10px] bg-indigo-200 text-indigo-900 px-1.5 py-0.5 rounded"><i class="fa-solid fa-shield-halved mr-0.5"></i> YÖNETİM BİLDİRİMİ</span>
                        <span class="text-[10px] text-indigo-700">${o.date ? new Date(o.date).toLocaleDateString('tr-TR') : ''}</span>
                    </div>
                    <p class="font-bold">${window.escapeHtml(o.title || '')}</p>
                    ${o.body ? `<p class="text-[10px] text-gray-600">${window.escapeHtml(o.body)}</p>` : ''}
                `;
            } else if (o.type === 'harvest_alert') {
                // HASAT BİLDİRİM KARTI ("Bana Haber Ver")
                div.className = "bg-orange-50 p-3 rounded-xl border border-orange-200 text-xs space-y-2 mb-2";
                div.innerHTML = `
                    <div class="flex justify-between items-center font-bold text-orange-900 border-b border-orange-200/50 pb-1 mb-1">
                        <span class="text-[10px] bg-orange-200 text-orange-900 px-1.5 py-0.5 rounded"><i class="fa-solid fa-seedling mr-0.5"></i> HASAT BİLDİRİMİ</span>
                        <span class="text-orange-700">${window.escapeHtml(o.monthLabel || '')}</span>
                    </div>
                    <p class="font-bold">🌱 ${window.escapeHtml(o.productName || '')} ${o.inSeason ? 'hasat sezonuna girdi!' : 'sezonu yaklaşıyor'}</p>
                    <p class="text-[10px] text-gray-600">${o.inSeason
                        ? (o.isPeak ? 'Bu ay <b>rekolte zirvesinde</b> — toplu alım için en uygun dönem.' : 'Ürün şu anda tedarik edilebilir durumda.')
                        : 'Önümüzdeki ay hasat başlıyor; üreticilerle şimdiden ön bağlantı kurabilirsiniz.'}</p>
                    ${o.district ? `<p class="text-[10px] text-gray-500"><i class="fa-solid fa-location-dot text-lux-gold mr-0.5"></i>Takip ettiğiniz ilçe: ${window.escapeHtml(o.district)}</p>` : ''}
                    <div class="flex gap-1.5 mt-2">
                        <button onclick="closeAccountModal(); window.harvestSearchListings('${window.jsAttr(o.category)}', '${window.jsAttr(o.keyword)}')" class="flex-1 bg-lux-dark hover:bg-lux-olive text-white px-2 py-1.5 rounded text-[10px] font-bold transition">İlanları Gör</button>
                        <button onclick="closeAccountModal(); window.harvestCreateRequest('${window.jsAttr(o.category)}', '${window.jsAttr(o.productName)}')" class="flex-1 bg-lux-gold hover:bg-[#ad9868] text-lux-dark px-2 py-1.5 rounded text-[10px] font-bold transition">Alım Talebi Aç</button>
                    </div>
                `;
            } else {
                // MEVCUT TEKLİF KARTLARI (Gelen/Giden)
                const isIncoming = o.type === 'incoming';
                div.className = isIncoming 
                    ? "bg-amber-50 p-3 rounded-xl border border-amber-200 text-xs space-y-2 mb-2"
                    : "bg-gray-50 p-3 rounded-xl border border-gray-200 text-xs space-y-2 mb-2";

                const statusColor = o.status === 'Onaylandı' ? 'text-emerald-700 bg-emerald-100' : (o.status === 'Reddedildi' ? 'text-red-700 bg-red-100' : 'text-amber-700 bg-amber-100');

                if (isIncoming) {
                    let cleanPhone = o.buyerPhone ? o.buyerPhone.replace(/[^0-9]/g, '') : '';
                    if (cleanPhone.startsWith('0')) cleanPhone = cleanPhone.substring(1);
                    const isSupply = o.offerKind === 'supply';
                    const waMsg = isSupply
                        ? `Merhaba ${o.buyerName || 'Üretici'}, ORONTES'teki "${o.listingTitle || 'alım talebim'}" başlıklı ALIM TALEBİME gönderdiğiniz ${o.offeredPrice || 'belirtilmemiş'} TL'lik tedarik teklifi hakkında görüşmek istiyorum.`
                        : `Merhaba ${o.buyerName || 'Alıcı'}, "${o.listingTitle || 'İlan'}" ilanım için verdiğiniz ${o.offeredPrice || 'belirtilmemiş'} TL teklif/mesaj üzerine görüşmek istiyorum.`;
                    const waUrl = cleanPhone ? `https://wa.me/90${cleanPhone}?text=${encodeURIComponent(waMsg)}` : '#';

                    div.innerHTML = `
                        <div class="flex justify-between items-center font-bold text-amber-900 border-b border-amber-200/50 pb-1 mb-1">
                            ${window.getOfferKindBadge(o.offerKind, true)}
                            <span class="text-emerald-700">${window.escapeHtml(String(o.offeredPrice || '?'))} TL</span>
                        </div>
                        <p class="font-bold ${isSupply ? 'cursor-pointer hover:text-lux-olive' : ''}" ${isSupply ? `onclick="closeAccountModal(); window.openOfferTargetModal('supply', '${window.escapeHtml(o.listingId)}')"` : ''}>📌 ${window.escapeHtml(o.listingTitle || 'İlan')} ${isSupply ? '<i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>' : ''}</p>
                        <p class="text-[10px] text-gray-600">Gönderen: <b>${window.escapeHtml(o.buyerName || 'Belirtilmemiş')}</b> (${window.escapeHtml(o.buyerPhone || 'Belirtilmedi')})</p>
                        <div class="flex justify-between items-center mt-2">
                            <span class="text-[10px] font-semibold px-2 py-0.5 rounded ${statusColor}">Durum: ${window.escapeHtml(o.status || 'Beklemede')}</span>
                            <div class="space-x-1">
                                <button onclick="updateOfferStatus('${window.escapeHtml(o.id)}', 'Onaylandı')" class="bg-emerald-600 text-white px-2 py-1 rounded text-[10px]">Onayla</button>
                                <button onclick="updateOfferStatus('${window.escapeHtml(o.id)}', 'Reddedildi')" class="bg-red-600 text-white px-2 py-1 rounded text-[10px]">Reddet</button>
                            </div>
                        </div>
                        ${o.note ? `<p class="text-[10px] text-gray-500 italic bg-amber-100/50 p-1.5 rounded">Not: "${window.escapeHtml(o.note)}"</p>` : ''}
                        ${cleanPhone ? `
                            <a href="${waUrl}" target="_blank" class="inline-flex items-center justify-center space-x-1 w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 rounded-lg text-[11px] transition shadow-sm mt-1">
                                <i class="fa-brands fa-whatsapp text-sm"></i>
                                <span>Kişiyle WhatsApp'tan Yazış</span>
                            </a>
                        ` : '<p class="text-[10px] text-red-500 italic">Telefon numarası belirtilmemiş.</p>'}
                        ${o.offerKind === 'subscription' && o.frequency ? `<p class="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 p-1.5 rounded mt-1"><i class="fa-solid fa-rotate mr-1"></i>Periyot: ${window.escapeHtml(o.frequency)}${o.subQty ? ` · Her teslimatta ${window.escapeHtml(String(o.subQty))}` : ''}${o.startDate ? ` · Başlangıç: ${window.escapeHtml(o.startDate)}` : ''}</p>` : ''}
                        ${o.status === 'Onaylandı' ? `
                            <div class="flex gap-1.5 pt-2 mt-1 border-t border-amber-200/60">
                                <button onclick="window.openRatingModal('${window.jsAttr(o.buyerUid)}', '${window.jsAttr(o.buyerName || 'Alıcı')}', 'buyer', '${window.jsAttr(o.id)}')" class="flex-1 bg-lux-gold hover:bg-[#ad9868] text-lux-dark font-bold py-1.5 rounded-lg text-[10px] transition">
                                    <i class="fa-solid fa-star mr-1"></i>${o.buyerRated ? 'Puanımı Güncelle' : 'Alıcıyı Değerlendir'}
                                </button>
                                <button onclick="window.openDisputeModal('${window.jsAttr(o.id)}', '${window.jsAttr(o.buyerUid)}', '${window.jsAttr(o.buyerName || '')}', '${window.jsAttr(o.listingTitle || '')}')" class="bg-red-50 hover:bg-red-100 text-red-600 font-bold py-1.5 px-2.5 rounded-lg text-[10px] transition border border-red-200 whitespace-nowrap">
                                    <i class="fa-solid fa-shield-halved mr-1"></i>Sorun Bildir
                                </button>
                            </div>
                        ` : ''}
                    `;
                } else {
                    const targetListing = window.findListing(o.listingId);
                    const counterpartyName = targetListing
                        ? (targetListing.seller || 'Satıcı')
                        : ((o.offerKind === 'supply' || o.offerKind === 'group') ? 'Alıcı' : 'Satıcı');
                    div.innerHTML = `
                        <div class="flex justify-between items-center font-bold text-gray-700 border-b border-gray-200 pb-1 mb-1">
                            ${window.getOfferKindBadge(o.offerKind, false)}
                            <span class="text-emerald-700">${window.escapeHtml(String(o.offeredPrice || '?'))} TL</span>
                        </div>
                        <p class="font-bold cursor-pointer hover:text-lux-olive" onclick="closeAccountModal(); window.openOfferTargetModal('${o.offerKind || 'listing'}', '${window.escapeHtml(o.listingId)}')">📌 ${window.escapeHtml(o.listingTitle || 'İlan')} <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i></p>
                        <div class="flex justify-between items-center mt-2">
                            <span class="text-[10px] font-semibold px-2 py-0.5 rounded ${statusColor}">Karşı Taraf Yanıtı: ${window.escapeHtml(o.status || 'Beklemede')}</span>
                            ${o.status === 'Onaylandı' ? `<span class="text-[10px] text-emerald-600 font-bold"><i class="fa-solid fa-check-circle"></i> Onaylandı, iletişime geçilecektir.</span>` : ''}
                        </div>
                        ${o.note ? `<p class="text-[10px] text-gray-500 italic bg-gray-100 p-1.5 rounded mt-1">İlettiğim Not: "${window.escapeHtml(o.note)}"</p>` : ''}
                        ${o.offerKind === 'subscription' && o.frequency ? `<p class="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 p-1.5 rounded mt-1"><i class="fa-solid fa-rotate mr-1"></i>Periyot: ${window.escapeHtml(o.frequency)}${o.subQty ? ` · ${window.escapeHtml(String(o.subQty))}` : ''}</p>` : ''}
                        ${o.status === 'Onaylandı' ? `
                            <div class="flex gap-1.5 pt-2 mt-1 border-t border-gray-200">
                                <button onclick="window.openRatingModal('${window.jsAttr(o.sellerUid)}', '${window.jsAttr(counterpartyName)}', 'seller', '${window.jsAttr(o.id)}')" class="flex-1 bg-lux-gold hover:bg-[#ad9868] text-lux-dark font-bold py-1.5 rounded-lg text-[10px] transition">
                                    <i class="fa-solid fa-star mr-1"></i>${o.sellerRated ? 'Puanımı Güncelle' : 'Satıcıyı Değerlendir'}
                                </button>
                                <button onclick="window.openDisputeModal('${window.jsAttr(o.id)}', '${window.jsAttr(o.sellerUid)}', '${window.jsAttr(counterpartyName)}', '${window.jsAttr(o.listingTitle || '')}')" class="bg-red-50 hover:bg-red-100 text-red-600 font-bold py-1.5 px-2.5 rounded-lg text-[10px] transition border border-red-200 whitespace-nowrap">
                                    <i class="fa-solid fa-shield-halved mr-1"></i>Sorun Bildir
                                </button>
                            </div>
                        ` : ''}
                    `;
                }
            }
            container.appendChild(div);
        });
    } catch(err) {
        container.innerHTML = `<p class="text-xs text-red-400">Talepler yüklenirken hata oluştu.</p>`;
    }
};

window.updateOfferStatus = async function(offerId, status) {
    try {
        await update(ref(db, `offers/${offerId}`), { status: status, statusAt: Date.now() });
        window.showToast(`Talep durumu "${status}" olarak güncellendi.`, "success");
        window.loadIncomingOffers();
    } catch(err) {
        window.showToast("Hata: " + err.message, "error");
    }
};

window.escapeHtml = function(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
    }[ch]));
};

window.getListingLocationText = function(item) {
    if (item.outsideHatay) {
        if (item.realProvince && item.realDistrict) return `${item.realProvince} / ${item.realDistrict}`;
        if (item.realProvince) return item.realProvince;
        return 'Hatay Dışı';
    }
    return item.district || '';
};

/* ---------------- GERÇEK KİMLİK & MAHALLE / KÖY GÖRÜNÜRLÜĞÜ ----------------
   Anonim ilan yayınlanamaz: ilan sahibinin gerçek ad soyadı (veya firma ünvanı)
   ve mahalle / köy bilgisi zorunludur ve ilanda herkese görünür. */

/* İlanın mahalle / köy bilgisi (eski kayıtlarda bulunmayabilir) */
window.getListingNeighborhoodText = function (item) {
    if (!item) return '';
    return String(item.neighborhood || '').trim();
};

/* İlçe + mahalle/köy birleşik konum metni */
window.getListingPlaceText = function (item) {
    const base = window.getListingLocationText(item);
    const mah = window.getListingNeighborhoodText(item);
    if (base && mah) return base + ' · ' + mah;
    return base || mah || '';
};

/* Anonim/rumuz kabul edilmeyen ifadeler */
window.ORONTES_ANON_NAME_WORDS = [
    'anonim', 'anonymous', 'gizli', 'isimsiz', 'adsiz', 'bilinmiyor', 'belirsiz', 'belirtilmedi',
    'kullanici', 'user', 'misafir', 'guest', 'test', 'deneme', 'admin', 'yonetici',
    'satici', 'alici', 'kisi', 'sahis', 'yok', 'nickname', 'rumuz', 'takmaad',
    'xxx', 'yyy', 'zzz', 'abc', 'asd', 'asdf', 'qwe', 'qwerty', 'aaa', 'sss', 'ddd', '123', '1234'
];

/* Türkçe karakterleri sadeleştirip karşılaştırmaya hazırlar */
window.orontesNormalizeText = function (value) {
    return String(value ?? '')
        .toLocaleLowerCase('tr-TR')
        .replace(/ı/g, 'i').replace(/İ/g, 'i')
        .replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u')
        .replace(/ö/g, 'o').replace(/ç/g, 'c')
        .replace(/\s+/g, ' ')
        .trim();
};

/* Boşlukları sadeleştirir (form girdileri için) */
window.orontesTidySpaces = function (value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
};

/* İlan sahibinin gerçek adı mı? { ok, message } döndürür. */
window.validateRealName = function (rawName) {
    const name = window.orontesTidySpaces(rawName);

    if (name.length < 5) {
        return { ok: false, message: 'Lütfen gerçek ad ve soyadınızı (veya firma ünvanınızı) tam olarak yazın.' };
    }
    if (name.length > 70) {
        return { ok: false, message: 'Ad soyad / firma ünvanı en fazla 70 karakter olabilir.' };
    }
    // İzin verilen karakterler: harfler, rakamlar, boşluk ve . ' - & /
    if (!/^[\p{L}0-9 .'\-&/]+$/u.test(name)) {
        return { ok: false, message: 'Ad soyad yalnızca harf, rakam ve . - & / işaretleri içerebilir.' };
    }

    const tokens = name.split(' ').filter(Boolean);
    const letterTokens = tokens.filter(tk => /^[\p{L}.'\-]{2,}$/u.test(tk));
    if (letterTokens.length < 2) {
        return { ok: false, message: 'Anonim ilan yayınlanamaz: en az ad ve soyad olacak şekilde gerçek adınızı yazın (örn: Ahmet Yılmaz).' };
    }

    const normalized = window.orontesNormalizeText(name);
    const normTokens = normalized.split(' ').filter(Boolean);
    const anonHit = normTokens.some(tk => window.ORONTES_ANON_NAME_WORDS.indexOf(tk) !== -1)
        || window.ORONTES_ANON_NAME_WORDS.indexOf(normalized.replace(/ /g, '')) !== -1;
    if (anonHit) {
        return { ok: false, message: 'Anonim / takma ad kullanılamaz. Lütfen gerçek ad soyadınızı yazın.' };
    }

    // "aaa bbb" gibi tek harfin tekrarından oluşan uydurma isimleri engelle
    if (normTokens.some(tk => tk.length >= 3 && /^(.)\1+$/.test(tk))) {
        return { ok: false, message: 'Geçerli bir ad soyad girin (tekrar eden harflerden oluşan isim kabul edilmez).' };
    }

    return { ok: true, value: name };
};

/* Mahalle / köy bilgisi doğrulaması — { ok, message } döndürür. */
window.validateNeighborhood = function (rawValue) {
    const value = window.orontesTidySpaces(rawValue);

    if (value.length < 3) {
        return { ok: false, message: 'Mahalle / köy bilgisi zorunludur (örn: Kışlak Mahallesi).' };
    }
    if (value.length > 60) {
        return { ok: false, message: 'Mahalle / köy bilgisi en fazla 60 karakter olabilir.' };
    }
    if (!/\p{L}{2,}/u.test(value)) {
        return { ok: false, message: 'Geçerli bir mahalle / köy adı girin.' };
    }

    const normalized = window.orontesNormalizeText(value);
    if (window.ORONTES_ANON_NAME_WORDS.indexOf(normalized.replace(/ /g, '')) !== -1) {
        return { ok: false, message: 'Mahalle / köy bilgisi gizlenemez. Lütfen gerçek mahalle veya köy adını yazın.' };
    }

    return { ok: true, value: value };
};

const categoryEmojis = {
    "Zeytin & Yağ": "🫒",
    "Narenciye": "🍊",
    "Salça & Sos": "🌶️",
    "Bakliyat & Hububat": "🌾",
    "Sebze & Sera": "🥬",
    "Canlı Hayvan & Süt": "🐄",
    "Fide & Tohum": "🌱",
    "El Sanatları": "🎨",
    "Giyim & Aksesuar": "🧶",
    "Ev Yapımı Ürünler": "🍯",
    "Tadilat & Tamirat": "🛠️",
    "Özel Ders": "📚",
    "Temizlik": "🧹",
    "Tarım İşçiliği": "🧑‍🌾",
    "Nakliye & Lojistik": "🚛",
    "Diğer": "📦"
};

/* ------------------------------- ÖLÇÜM -------------------------------
   1) Kendi sayaçlarımız (çerezsiz, onay gerektirmez): aylık WhatsApp iletişim sayısı, ilan ve kayıt sayısı,
      ilan başına WhatsApp sayısı. Kişisel veri içermez; sadece sayı tutulur.
   2) Google Analytics: yalnızca ziyaretçi çerez bildiriminde "Kabul et" derse yüklenir. */
window.monthKey = function() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
window.bumpCounter = function(name) {
    try { update(ref(db, `stats/monthly/${window.monthKey()}`), { [name]: increment(1) }).catch(() => {}); } catch (e) {}
};
window.analyticsInstance = null;
window.analyticsLog = null;
window.track = function(eventName, params) {
    try { if (window.analyticsInstance && window.analyticsLog) window.analyticsLog(window.analyticsInstance, eventName, params || {}); } catch (e) {}
};

/* WhatsApp iletişim düğmeleri (wa.me) — sayfadaki bütün bağlantılar tek yerden sayılır.
   Aynı oturumda aynı ilan için yalnızca bir kez sayılır. */
document.addEventListener('click', (e) => {
    const link = e.target.closest && e.target.closest('a[href^="https://wa.me/"]');
    if (!link) return;
    const kind = link.dataset.contactKind || 'diger';
    const targetId = link.dataset.contactId || '';
    const onceKey = `wa:${kind}:${targetId || link.href}`;
    try { if (sessionStorage.getItem(onceKey)) return; sessionStorage.setItem(onceKey, '1'); } catch (err) {}
    window.bumpCounter('whatsapp');
    if (kind === 'ilan' && targetId) {
        try { update(ref(db, `listingStats/${targetId}`), { whatsapp: increment(1) }).catch(() => {}); } catch (err) {}
    }
    window.track('whatsapp_contact', { kind: kind, category: link.dataset.contactCategory || '' });
}, true);

/* Çerez onayı */
window.CONSENT_KEY = 'orontes_consent';
window.getConsent = function() { try { return localStorage.getItem(window.CONSENT_KEY); } catch (e) { return null; } };
window.loadAnalytics = async function() {
    if (window.analyticsInstance) return;
    try {
        const mod = await import("https://www.gstatic.com/firebasejs/10.8.0/firebase-analytics.js");
        if (!(await mod.isSupported())) return;
        window.analyticsInstance = mod.getAnalytics(app);
        window.analyticsLog = mod.logEvent;
    } catch (err) { console.warn('Analiz aracı yüklenemedi:', err); }
};
window.setConsent = function(granted) {
    try { localStorage.setItem(window.CONSENT_KEY, granted ? 'granted' : 'denied'); } catch (e) {}
    const banner = document.getElementById('consent-banner');
    if (banner) banner.classList.add('hidden');
    if (granted) window.loadAnalytics();
    else if (window.analyticsInstance) {
        window.showToast('Tercihiniz kaydedildi. Değişikliğin tamamen uygulanması için sayfayı yenileyin.', 'success');
    }
};
window.openConsentBanner = function() {
    const banner = document.getElementById('consent-banner');
    if (banner) banner.classList.remove('hidden');
};
(function initConsent() {
    const c = window.getConsent();
    if (c === 'granted') window.loadAnalytics();
    else if (!c) {
        const show = () => window.openConsentBanner();
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
    }
})();

/* ------------------------------- BÖLÜMLER (SEKMELER) -------------------------------
   Sayfa dört bölüme ayrıldı; aynı anda yalnızca biri görünür. Hiçbir bölüm silinmedi.
   Adres çubuğunda #vitrin, #talepler, #birlikte, #hasat ile doğrudan açılabilir; geri tuşu çalışır. */
window.VIEWS = {
    vitrin: ['filter-section', 'listings-main'],
    talepler: ['buyrequests-section'],
    birlikte: ['groupbuys-section'],
    hasat: ['harvest-section']
};
window.VIEW_KEY = 'orontes_view';
window.WELCOME_KEY = 'orontes_welcomed';
window.currentView = null;

window.scrollToElement = function (el) {
    if (!el) return;
    const header = document.querySelector('header');
    const offset = (header ? header.offsetHeight : 0) + 8;
    const top = el.getBoundingClientRect().top + window.scrollY - offset;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
};

window.showView = function (name, opts) {
    const o = Object.assign({ scroll: true, push: true }, opts || {});
    if (!window.VIEWS[name]) name = 'vitrin';
    Object.entries(window.VIEWS).forEach(([view, ids]) => {
        ids.forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.classList.toggle('hidden', view !== name);
        });
    });
    document.querySelectorAll('[data-view-tab]').forEach((btn) => {
        if (btn.dataset.viewTab === name) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    const changed = window.currentView !== name;
    window.currentView = name;
    try { localStorage.setItem(window.VIEW_KEY, name); } catch (e) {}
    if (o.push && changed) {
        try { history.pushState({ view: name }, '', window.location.pathname + '#' + name); } catch (e) {}
    }
    // Bölüme bilerek gelindi: daha önce "Gizle" ile kapatılmışsa içeriği aç
    const collapsible = { hasat: ['harvest-body', 'harvest-collapse-btn', 'orontes_harvest_open'], birlikte: ['groupbuys-body', 'gb-collapse-btn', 'orontes_gb_open'] }[name];
    if (collapsible) {
        const body = document.getElementById(collapsible[0]);
        if (body && body.classList.contains('hidden') && typeof window.toggleCollapse === 'function') window.toggleCollapse(...collapsible);
    }
    if (name === 'vitrin') {
        // Gizliyken çizilen haritalar boyutunu yeniden hesaplamalı
        setTimeout(() => {
            try { if (window.globalMapInstance) window.globalMapInstance.invalidateSize(); } catch (e) {}
            try { if (window.districtMapInstance) window.districtMapInstance.invalidateSize(); } catch (e) {}
        }, 150);
    }
    if (o.scroll) {
        const first = document.getElementById(window.VIEWS[name][0]);
        const hero = document.getElementById('hero-section');
        // Kullanıcı sayfanın üstündeyse kaydırma; aşağıdaysa bölümün başına götür
        if (first && hero && window.scrollY > hero.offsetTop + hero.offsetHeight - 80) window.scrollToElement(first);
    }
    if (changed) window.track('view_section', { section: name });
};

/* Bir öğeyi gösterir: önce bulunduğu bölüme geçer, sonra oraya kaydırır */
window.goToSection = function (elementId) {
    const el = document.getElementById(elementId);
    if (!el) return;
    const view = Object.keys(window.VIEWS).find((v) => window.VIEWS[v].some((id) => {
        const box = document.getElementById(id);
        return box && (box === el || box.contains(el));
    }));
    if (view) window.showView(view, { scroll: false });
    setTimeout(() => window.scrollToElement(el), 60);
};

window.toggleAdvancedFilters = function () {
    const sec = document.getElementById('filter-section');
    const btn = document.getElementById('adv-filter-toggle');
    if (!sec) return;
    const open = sec.classList.toggle('adv-open');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
};

/* İlk giriş ekranı */
window.openWelcome = function () {
    const box = document.getElementById('welcome-overlay');
    if (box) box.classList.remove('hidden');
};
window.chooseWelcome = function (choice) {
    try { localStorage.setItem(window.WELCOME_KEY, '1'); } catch (e) {}
    const box = document.getElementById('welcome-overlay');
    if (box) box.classList.add('hidden');
    window.track('welcome_choice', { choice: choice });
    if (choice === 'ilan') {
        window.showView('vitrin', { scroll: false });
        if (typeof window.openFormModal === 'function') window.openFormModal();
        return;
    }
    window.showView(choice);
    const first = document.getElementById((window.VIEWS[choice] || window.VIEWS.vitrin)[0]);
    if (first) setTimeout(() => window.scrollToElement(first), 60);
};

window.addEventListener('popstate', (e) => {
    // Geri/ileri tuşu: adresteki bölüme, yoksa o sayfa kaydındaki bölüme dön
    const h = (window.location.hash || '').replace('#', '');
    const v = window.VIEWS[h] ? h : ((e.state && e.state.view) || 'vitrin');
    window.showView(v, { push: false });
});

(function initViews() {
    const start = () => {
        const params = new URLSearchParams(window.location.search);
        const hash = (window.location.hash || '').replace('#', '');
        const deepLink = params.get('ilan') ? 'vitrin' : params.get('talep') ? 'talepler' : params.get('birlikte') ? 'birlikte' : null;
        let saved = null;
        try { saved = localStorage.getItem(window.VIEW_KEY); } catch (e) {}
        const initial = window.VIEWS[hash] ? hash : (deepLink || (window.VIEWS[saved] ? saved : 'vitrin'));
        window.showView(initial, { scroll: false, push: false });
        try { history.replaceState({ view: initial }, ''); } catch (e) {}
        let welcomed = null;
        try { welcomed = localStorage.getItem(window.WELCOME_KEY); } catch (e) {}
        if (!welcomed && !hash && !deepLink) window.openWelcome();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

/* İlanda fotoğraf yoksa gösterilen yer tutucu.
   Önceden stok (Unsplash) fotoğraflar kullanılıyordu; alıcı bunları gerçek ürün fotoğrafı sanabilirdi.
   Artık kategori adını taşıyan sade bir görsel üretiliyor ve veritabanına kaydedilmiyor. */
window.DEFAULT_IMAGE_ICONS = {
    'Zeytin & Yağ': '🫒', 'Narenciye': '🍊', 'Salça & Sos': '🍅', 'Bakliyat & Hububat': '🌾',
    'Sebze & Sera': '🥬', 'Nakliye & Lojistik': '🚚', 'El Sanatları': '🧶', 'Giyim & Aksesuar': '👕',
    'Ev Yapımı Ürünler': '🫙', 'Tadilat & Tamirat': '🛠️', 'Özel Ders': '📚', 'Temizlik': '🧽',
    'Tarım İşçiliği': '👩‍🌾'
};
window.getDefaultImage = function(category) {
    const icon = window.DEFAULT_IMAGE_ICONS[category] || '📦';
    const label = String(category || 'Ürün').replace(/[<>&"']/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">`
        + `<rect width="600" height="400" fill="#f3efe4"/>`
        + `<text x="300" y="190" font-size="96" text-anchor="middle">${icon}</text>`
        + `<text x="300" y="268" font-family="sans-serif" font-size="30" font-weight="600" fill="#07332c" text-anchor="middle">${label}</text>`
        + `<text x="300" y="310" font-family="sans-serif" font-size="22" fill="#7a7466" text-anchor="middle">Fotoğraf eklenmedi</text>`
        + `</svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
};

/* Eski ilanlarda kayıtlı stok görselleri de yer tutucuyla değiştirir. */
window.hasRealImage = function(item) {
    const src = item && item.image;
    return !!src && !/images\.unsplash\.com/.test(src) && !src.startsWith('data:image/svg+xml');
};
window.isValidThumb = function(src) {
    return typeof src === 'string' && (/^https:\/\//.test(src) || src.startsWith('data:image/'));
};
window.listingImage = function(item) {
    if (window.hasRealImage(item)) return item.image;
    if (item && window.isValidThumb(item.thumb)) return item.thumb;
    return window.getDefaultImage(item && item.category);
};

/* Listelerde küçük önizleme kullanılır; büyük fotoğraf yalnızca ilan detayında indirilir. */
window.listingThumb = function(item) {
    if (item && window.isValidThumb(item.thumb)) return item.thumb;
    return window.listingImage(item);
};

/* ------------------------------- FOTOĞRAF DEPOSU ------------------------------- */

window.LISTING_IMAGE_SIZES = { full: 1200, thumb: 480 };
window.MAX_UPLOAD_BYTES = 900 * 1024;   // Storage kuralı 1 MB'a izin verir; payı korumak için 900 KB

/* Bir görseli (dosya ya da base64) istenen kenar uzunluğuna küçültüp JPEG Blob'a çevirir.
   Sonuç sınırı aşarsa kaliteyi düşürerek tekrar dener. */
window.resizeImageToBlob = function(source, maxSide, quality, maxBytes) {
    const limit = maxBytes || window.MAX_UPLOAD_BYTES;
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onerror = () => reject(new Error('Görsel işlenemedi. Lütfen başka bir dosya deneyin.'));
        img.onload = () => {
            let w = img.width, h = img.height;
            const scale = Math.min(1, maxSide / Math.max(w, h));
            w = Math.round(w * scale); h = Math.round(h * scale);
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            canvas.getContext('2d').drawImage(img, 0, 0, w, h);
            const tryEncode = (q) => canvas.toBlob((blob) => {
                if (!blob) { reject(new Error('Görsel sıkıştırılamadı.')); return; }
                if (blob.size > limit && q > 0.4) tryEncode(q - 0.1);
                else resolve(blob);
            }, 'image/jpeg', q);
            tryEncode(quality);
        };
        if (typeof source === 'string') { img.src = source; return; }
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Dosya okunamadı. Lütfen tekrar deneyin.'));
        reader.onload = (ev) => { img.src = ev.target.result; };
        reader.readAsDataURL(source);
    });
};

/* İlan fotoğrafını büyük + küçük iki boyutta depoya yükler ve linklerini döndürür.
   Servis değişirse yalnızca bu fonksiyon değişir; veritabanında sadece link tutulur. */
window.uploadListingImages = async function(source, ownerUid, listingId) {
    if (!storage) throw new Error('Fotoğraf deposu hazır değil.');
    const [fullBlob, thumbBlob] = await Promise.all([
        window.resizeImageToBlob(source, window.LISTING_IMAGE_SIZES.full, 0.8),
        window.resizeImageToBlob(source, window.LISTING_IMAGE_SIZES.thumb, 0.72)
    ]);
    const stamp = Date.now();
    const meta = { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000' };
    const fullRef = storageRef(storage, `listings/${ownerUid}/${listingId}/full_${stamp}.jpg`);
    const thumbRef = storageRef(storage, `listings/${ownerUid}/${listingId}/thumb_${stamp}.jpg`);
    await Promise.all([uploadBytes(fullRef, fullBlob, meta), uploadBytes(thumbRef, thumbBlob, meta)]);
    const [image, thumb] = await Promise.all([getDownloadURL(fullRef), getDownloadURL(thumbRef)]);
    return { image, thumb };
};

window.blobToDataUrl = function(blob) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Görsel okunamadı.'));
        r.readAsDataURL(blob);
    });
};

/* Ücretsiz plan: büyük fotoğraf veritabanında ayrı düğüme, önizleme ilanın içine (ikisi de base64). */
window.FREE_PLAN_SIZES = { full: 1000, thumb: 400, fullMaxBytes: 700 * 1024 };
window.makeDatabasePhoto = async function(source) {
    const [fullBlob, thumbBlob] = await Promise.all([
        window.resizeImageToBlob(source, window.FREE_PLAN_SIZES.full, 0.75, window.FREE_PLAN_SIZES.fullMaxBytes),
        window.resizeImageToBlob(source, window.FREE_PLAN_SIZES.thumb, 0.65, 120 * 1024)
    ]);
    const [fullData, thumb] = await Promise.all([window.blobToDataUrl(fullBlob), window.blobToDataUrl(thumbBlob)]);
    return { image: null, thumb, fullData };
};

/* Fotoğrafı saklamanın TEK giriş noktası: önce depoyu dener, depo yoksa veritabanı yöntemine geçer.
   Dönüş: { image, thumb, fullData } — fullData doluysa listingImages/{ilan} düğümüne yazılır. */
window.storageUnavailable = false;
window.storeListingPhoto = async function(source, ownerUid, listingId) {
    if (storage && !window.storageUnavailable) {
        try {
            // Güvenlik ağı: depo 20 saniyede yanıt vermezse ücretsiz yönteme geçilir
            const urls = await Promise.race([
                window.uploadListingImages(source, ownerUid, listingId),
                new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Depo zaman aşımı'), { code: 'timeout' })), 20000))
            ]);
            return { image: urls.image, thumb: urls.thumb, fullData: null };
        } catch (err) {
            window.storageUnavailable = true;   // bu oturumda tekrar denenmez
            console.info('Fotoğraf deposu kullanılamıyor, ücretsiz yöntemle kaydediliyor:', err && err.code);
        }
    }
    return window.makeDatabasePhoto(source);
};

/* Ücretsiz yöntemde büyük fotoğraf yalnızca ilan detayı açılınca indirilir. */
window.fullImageCache = {};
window.loadFullImage = async function(item) {
    if (!item || !item.id || !item.hasFullImage) return null;
    if (window.fullImageCache[item.id]) return window.fullImageCache[item.id];
    try {
        const snap = await get(ref(db, 'listingImages/' + item.id + '/data'));
        const data = snap.val();
        if (data) window.fullImageCache[item.id] = data;
        return data || null;
    } catch (err) { console.warn('Büyük fotoğraf alınamadı:', err); return null; }
};

/* Bir ilanın bütün fotoğraflarını (depo + veritabanı) siler. Hata verse de devam eder. */
window.deleteListingPhotos = async function(listingId, item) {
    if (item) await window.deleteStoredImages([item.image, item.thumb]);
    try { await remove(ref(db, 'listingImages/' + listingId)); } catch (err) { /* yoksa sorun değil */ }
};

/* Depodaki fotoğrafları siler (yalnızca Storage linkleri; diğerlerine dokunmaz). Hata verse de devam eder. */
window.deleteStoredImages = async function(urls) {
    if (!storage) return;
    for (const url of urls) {
        if (typeof url !== 'string' || !url.includes('firebasestorage.googleapis.com')) continue;
        try { await deleteObject(storageRef(storage, url)); } catch (err) { console.warn('Fotoğraf silinemedi:', err); }
    }
};

/* YÖNETİCİ ARACI (tarayıcı konsolunda: await migrateImages())
   - Eski ilanlardaki büyük base64 fotoğrafları önizleme + ayrı büyük fotoğraf düzenine geçirir
   - Depo (Blaze) açıldıktan sonra tekrar çalıştırılırsa veritabanındaki fotoğrafları depoya taşır
   - İlanlardaki e-postaları ve toplu alım katılımcılarındaki telefonları temizler
   Birden fazla kez çalıştırmak güvenlidir. */
window.migrateImages = async function() {
    if (!window.isCurrentUserAdmin()) { console.warn('Bu işlem yalnızca yönetici içindir.'); return; }
    window.storageUnavailable = false;   // depo yeni açılmış olabilir, yeniden dene
    const report = { düzenlenen: 0, depoyaTaşınan: 0, hatalı: 0, telefonSilinen: 0 };
    const snap = await get(ref(db, 'listings'));
    for (const [id, item] of Object.entries(snap.val() || {})) {
        const patch = {};
        let fullData = null, dropFullNode = false;
        try {
            let source = null;
            if (typeof item.image === 'string' && item.image.startsWith('data:image/')) source = item.image;
            else if (item.hasFullImage && !window.storageUnavailable && storage) {
                const fullSnap = await get(ref(db, 'listingImages/' + id + '/data'));
                source = fullSnap.val();
            }
            if (source && item.uid) {
                const res = await window.storeListingPhoto(source, item.uid, id);
                patch.image = res.image; patch.thumb = res.thumb;
                if (res.fullData) { fullData = res.fullData; patch.hasFullImage = true; report.düzenlenen++; }
                else { patch.hasFullImage = null; dropFullNode = !!item.hasFullImage; report.depoyaTaşınan++; }
            }
        } catch (err) { console.warn('Fotoğraf işlenemedi:', id, err); report.hatalı++; }
        if (item.userEmail) patch.userEmail = null;
        if (!Object.keys(patch).length) continue;
        try {
            if (fullData) await update(ref(db, 'listingImages/' + id), { uid: item.uid, data: fullData });
            await update(ref(db, 'listings/' + id), patch);
            if (dropFullNode) await remove(ref(db, 'listingImages/' + id));
        } catch (err) { console.warn('İlan güncellenemedi:', id, err); report.hatalı++; }
    }
    const gbSnap = await get(ref(db, 'groupBuys'));
    for (const [gbId, gb] of Object.entries(gbSnap.val() || {})) {
        for (const [uid, part] of Object.entries(gb.participants || {})) {
            if (part && part.phone !== undefined) {
                try {
                    await update(ref(db, `groupBuys/${gbId}/participants/${uid}`), { phone: null });
                    report.telefonSilinen++;
                } catch (err) { console.warn('Telefon silinemedi:', gbId, uid, err); }
            }
        }
    }
    console.log('Taşıma bitti:', report);
    return report;
};

const districtCoords = {
    'Altınözü': [36.1176, 36.2472],
    'Antakya': [36.2023, 36.1613],
    'Arsuz': [36.4111, 35.8858],
    'Defne': [36.1952, 36.1477],
    'Dörtyol': [36.8528, 36.2239],
    'Kumlu': [36.3627, 36.4511],
    'Payas': [36.7500, 36.2170],
    'Erzin': [36.9531, 36.2031],
    'İskenderun': [36.5872, 36.1733],
    'Kırıkhan': [36.4981, 36.3564],
    'Samandağ': [36.0842, 35.9575],
    'Reyhanlı': [36.2683, 36.5681],
    'Hassa': [36.7972, 36.5186],
    'Belen': [36.4889, 36.1944],
    'Yayladağı': [35.9033, 36.0594]
};

window.renderGlobalMap = function(containerId = 'global-map') {
    const mapEl = document.getElementById(containerId);
    if (!mapEl) return; 

    if (window.globalMapInstance) {
        window.globalMapInstance.remove();
    }

    window.globalMapInstance = L.map(containerId).setView([36.2023, 36.1613], 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '© OpenStreetMap'
    }).addTo(window.globalMapInstance);

    if (typeof L.markerClusterGroup === 'function') {
        window.markerClusterGroup = L.markerClusterGroup({
            chunkedLoading: true,
            maxClusterRadius: 50
        });
    }

    const items = window.filteredListings || [];
    items.forEach(item => {
        if (item.lat && item.lng) {
            const marker = L.marker([item.lat, item.lng])
                .bindPopup(`
                    <div style="text-align:center; min-width: 120px;">
                        <img src="${escapeHtml(window.listingThumb(item))}" loading="lazy" style="width:100%; height:70px; object-fit:cover; border-radius:6px; margin-bottom:5px;">
                        <b style="font-size:12px; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(item.title)}</b>
                        <span style="color:#10b981; font-weight:bold; font-size:11px;">${item.price} TL</span><br>
                        <button onclick="openDetailModal('${escapeHtml(item.id)}')" style="margin-top:6px; padding:4px 10px; background:#1a1a1a; color:#fff; border:none; border-radius:4px; cursor:pointer; font-size:10px; width:100%;">İncele</button>
                    </div>
                `);
            
            if (window.markerClusterGroup) {
                window.markerClusterGroup.addLayer(marker);
            } else {
                marker.addTo(window.globalMapInstance);
            }
        }
    });

    if (window.markerClusterGroup) {
        window.globalMapInstance.addLayer(window.markerClusterGroup);
    }
    
    setTimeout(() => {
        if(window.globalMapInstance) window.globalMapInstance.invalidateSize();
    }, 250);
};

function renderMap(lat, lng, district) {
    const coords = (lat && lng) ? [lat, lng] : (districtCoords[district] || [36.2023, 36.1613]);
    if (window.mapInstance) {
        window.mapInstance.remove();
    }

    window.mapInstance = L.map('map').setView(coords, 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '© OpenStreetMap'
    }).addTo(window.mapInstance);

    L.marker(coords).addTo(window.mapInstance)
        .bindPopup(`<b>ORONTES İlan Konumu</b><br>Hatay / ${escapeHtml(district)}`)
        .openPopup();
        
    setTimeout(() => {
        if(window.mapInstance) window.mapInstance.invalidateSize();
    }, 250);
}

function initFormMap(lat, lng, district) {
    const coords = (lat && lng) ? [lat, lng] : (districtCoords[district] || [36.2023, 36.1613]);
    if (window.formMapInstance) {
        window.formMapInstance.remove();
    }
    window.formMarker = null;

    window.formMapInstance = L.map('form-map').setView(coords, 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '© OpenStreetMap'
    }).addTo(window.formMapInstance);

    if (lat && lng) {
        window.formMarker = L.marker([lat, lng]).addTo(window.formMapInstance);
        document.getElementById('form-lat').value = lat;
        document.getElementById('form-lng').value = lng;
    }

    window.formMapInstance.on('click', function(e) {
        const clickedLat = e.latlng.lat;
        const clickedLng = e.latlng.lng;

        if (window.formMarker) {
            window.formMarker.setLatLng([clickedLat, clickedLng]);
        } else {
            window.formMarker = L.marker([clickedLat, clickedLng]).addTo(window.formMapInstance);
        }

        window.resolveLocation(clickedLat, clickedLng);
    });

    setTimeout(() => {
        if(window.formMapInstance) window.formMapInstance.invalidateSize();
    }, 250);
}

window.locationOutsideHatay = null;

/* Nominatim (OpenStreetMap) kullanım kuralı: saniyede en fazla 1 istek ve tekrar eden istekleri önbelleğe almak.
   Sonuçlar tarayıcıda 30 gün saklanır; aynı konum ya da adres tekrar sorulunca ağa çıkılmaz. */
window.NOMINATIM_CACHE_DAYS = 30;
window.nominatimMemory = {};
window.nominatimQueue = Promise.resolve();
window.nominatimPending = {};
window.nominatimFetch = function(url) {
    const key = 'nomi:' + url;
    if (window.nominatimMemory[key]) return Promise.resolve(window.nominatimMemory[key]);
    try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null');
        if (saved && Date.now() - saved.t < window.NOMINATIM_CACHE_DAYS * 864e5) {
            window.nominatimMemory[key] = saved.d;
            return Promise.resolve(saved.d);
        }
    } catch (e) { /* depolama kapalıysa önbelleksiz devam */ }

    const run = async () => {
        const res = await fetch(url, { headers: { 'Accept-Language': 'tr' } });
        if (!res.ok) throw new Error('Ağ hatası');
        const data = await res.json();
        window.nominatimMemory[key] = data;
        try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: data })); } catch (e) {}
        return data;
    };
    // Aynı istek zaten yoldaysa onu bekle (ikinci kez ağa çıkma)
    if (window.nominatimPending[key]) return window.nominatimPending[key];
    // İstekleri sıraya koy: her biri bir öncekinden en az 1,1 saniye sonra çıkar
    const job = window.nominatimQueue.then(run);
    window.nominatimPending[key] = job;
    job.finally(() => { delete window.nominatimPending[key]; }).catch(() => {});
    window.nominatimQueue = job.catch(() => {}).then(() => new Promise(r => setTimeout(r, 1100)));
    return job;
};

window.resolveLocation = async function(lat, lng) {
    const banner = document.getElementById('outside-hatay-warning');
    const districtSelect = document.getElementById('form-district');
    window.locationOutsideHatay = null;
    banner.classList.add('hidden');

    try {
        // Koordinatı ~10 metreye yuvarla: aynı noktaya yakın tıklamalar önbellekten gelir
        const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${Number(lat).toFixed(4)}&lon=${Number(lng).toFixed(4)}&zoom=14&addressdetails=1`;
        const data = await window.nominatimFetch(url);

        const waterTypes = ['water', 'sea', 'bay', 'strait', 'ocean', 'reef'];
        const isSea = !data || data.error || !data.address || !data.address.country ||
            waterTypes.includes(data.type) || waterTypes.includes(data.category);

        if (isSea) {
            window.showToast("Seçtiğiniz nokta kara üzerinde değil. Lütfen karayı işaretleyin.", "error");
            if (window.formMarker) {
                window.formMapInstance.removeLayer(window.formMarker);
                window.formMarker = null;
            }
            document.getElementById('form-lat').value = '';
            document.getElementById('form-lng').value = '';
            return;
        }

        document.getElementById('form-lat').value = lat;
        document.getElementById('form-lng').value = lng;

        const addr = data.address;

        /* YENİ: Mahalle / köy bilgisini konumdan otomatik doldur (bulunamazsa mevcut değer korunur) */
        const nbEl = document.getElementById('form-neighborhood');
        if (nbEl) {
            const detectedNeighborhood =
                addr.neighbourhood || addr.quarter || addr.village ||
                addr.hamlet || addr.suburb || addr.city_district || '';
            if (detectedNeighborhood) nbEl.value = String(detectedNeighborhood).trim();
        }

        const province = addr.province || addr.state || '';
        const isInsideHatay = province && province.toLocaleLowerCase('tr-TR').includes('hatay');

        if (isInsideHatay) {
            let matchedDistrict = null;
            const addressValues = Object.values(addr).map(v => String(v).toLocaleLowerCase('tr-TR'));
            
            for (const districtName of Object.keys(districtCoords)) {
                if (addressValues.some(val => val.includes(districtName.toLocaleLowerCase('tr-TR')))) {
                    matchedDistrict = districtName;
                    break;
                }
            }

            if (matchedDistrict) {
                districtSelect.value = matchedDistrict;
            } else {
                window.showToast("Konum Hatay sınırlarında ancak ilçe tam tespit edilemedi. Lütfen listeden seçin.", "warning");
            }
        } else {
            const detectedTownOrDistrict = addr.town || addr.city_district || addr.county || addr.municipality || addr.suburb || '';
            districtSelect.value = 'Hatay Dışı';
            window.locationOutsideHatay = { province, district: detectedTownOrDistrict };
            banner.innerText = `⚠️ Dikkat: Bu konum Hatay dışında — ${province}${detectedTownOrDistrict ? ' / ' + detectedTownOrDistrict : ''}. İlan "Hatay Dışı" olarak işaretlenecek.`;
            banner.classList.remove('hidden');
        }
    } catch (err) {
        console.warn('Konum çözümlenemedi:', err);
    }
};

window.geocodeAddress = async function() {
    const addressInput = document.getElementById('form-address');
    const queryStr = addressInput.value.trim();
    if (!queryStr) {
        window.showToast("Lütfen önce bir adres yazın.", "warning");
        return;
    }
    const btn = document.getElementById('geocode-btn');
    btn.disabled = true;
    btn.innerText = "Aranıyor...";

    try {
        const searchQuery = `${queryStr}, Hatay, Türkiye`;
        const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(searchQuery)}`;
        let results;
        try { results = await window.nominatimFetch(url); }
        catch (netErr) { window.showToast("Adres arama servisine şu an ulaşılamıyor. Konumu haritadan elle işaretleyebilirsiniz.", "error"); return; }

        if (!results || results.length === 0) {
            window.showToast("Adres bulunamadı. Lütfen haritadan elle işaretleyin.", "error");
            return;
        }

        const foundLat = parseFloat(results[0].lat);
        const foundLng = parseFloat(results[0].lon);

        if (window.formMapInstance) {
            window.formMapInstance.setView([foundLat, foundLng], 14);
            if (window.formMarker) {
                window.formMarker.setLatLng([foundLat, foundLng]);
            } else {
                window.formMarker = L.marker([foundLat, foundLng]).addTo(window.formMapInstance);
            }
        }

        await window.resolveLocation(foundLat, foundLng);
    } catch (err) {
        window.showToast("Adres aranırken hata oluştu.", "error");
    } finally {
        btn.disabled = false;
        btn.innerText = "Bul";
    }
};

window.toggleDynamicFields = function() {
    const bType = document.getElementById('form-business-type');
    const wholesaleBox = document.getElementById('wholesale-fields');
    if (wholesaleBox && bType) {
        wholesaleBox.classList.toggle('hidden', bType.value !== 'Toptancı');
    }

    const lTypeEl = document.getElementById('form-listing-type');
    if (!lTypeEl) return;
    const lType = lTypeEl.value;

    const bTypeContainer = document.getElementById('business-type-container'); 
    const customOrderBox = document.getElementById('custom-order-fields'); 
    const harvestContainer = document.getElementById('harvest-date-container');
    
    if (lType === 'hizmet') {
        if (bTypeContainer) bTypeContainer.classList.add('hidden'); 
        if (customOrderBox) customOrderBox.classList.add('hidden'); 
        if (harvestContainer) harvestContainer.classList.add('hidden');
    } else if (lType === 'el_yapimi') {
        if (bTypeContainer) bTypeContainer.classList.remove('hidden');
        if (customOrderBox) customOrderBox.classList.remove('hidden'); 
        if (harvestContainer) harvestContainer.classList.add('hidden');
    } else { 
        if (bTypeContainer) bTypeContainer.classList.remove('hidden');
        if (customOrderBox) customOrderBox.classList.add('hidden');
        if (harvestContainer) harvestContainer.classList.remove('hidden');
    }
};
window.toggleWholesaleFields = window.toggleDynamicFields;

function updateFormMapCenter(district) {
    const coords = districtCoords[district] || [36.2023, 36.1613];
    if (window.formMapInstance) {
        window.formMapInstance.setView(coords, 12);
    }
}

function shareOnWhatsApp() {
    window.track('share', { method: 'whatsapp', content_type: 'listing' });
    const item = window.findListing(window.activeListingId);
    if (!item) return;
    const text = `📌 YEREL PAZAR & HİZMET AĞI\n\n📌 ${item.title || ''}\n💰 Fiyat: ${item.price} TL ${item.unit ? '/ ' + item.unit : ''}\n📍 Konum: ${item.outsideHatay ? window.getListingLocationText(item) : 'Hatay / ' + (item.district || '')}\n\nİlanı İnceleyin: ${typeof window.getListingShareUrl === 'function' ? window.getListingShareUrl(item.id) : window.location.href}`;
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
}

function updateFavBtnStyle(id) {
    const btn = document.getElementById('detail-fav-btn');
    if(!btn) return;
    if (window.userExtraData.favorites && window.userExtraData.favorites[id]) {
        btn.className = "absolute bottom-3 right-3 w-9 h-9 rounded-full bg-red-600 text-white flex items-center justify-center text-base shadow hover:scale-110 transition";
    } else {
        btn.className = "absolute bottom-3 right-3 w-9 h-9 rounded-full bg-white/80 backdrop-blur-sm text-gray-600 flex items-center justify-center text-base shadow hover:scale-110 transition";
    }
}

function switchAccountTab(tab) {
    ['listings', 'favorites', 'offers', 'buyrequests', 'verification', 'settings'].forEach(t => {
        const el = document.getElementById(`tab-content-${t}`);
        const btnEl = document.getElementById(`tab-btn-${t}`);
        if (el) el.classList.add('hidden');
        if (btnEl) btnEl.className = "pb-2 px-3 border-b-2 border-transparent hover:text-lux-dark";
    });

    const activeEl = document.getElementById(`tab-content-${tab}`);
    const activeBtnEl = document.getElementById(`tab-btn-${tab}`);
    if (activeEl) activeEl.classList.remove('hidden');
    if (activeBtnEl) activeBtnEl.className = "pb-2 px-3 border-b-2 border-lux-dark text-lux-dark";

    if (tab === 'favorites') loadFavoriteListings();
    if (tab === 'offers') {
        window.loadIncomingOffers();
        if (typeof window.markInboxAsSeen === 'function') window.markInboxAsSeen();
    }
    if (tab === 'buyrequests' && typeof window.loadMyBuyRequests === 'function') window.loadMyBuyRequests();
    if (tab === 'buyrequests' && typeof window.loadMyGroupBuys === 'function') window.loadMyGroupBuys();
    if (tab === 'verification' && typeof window.loadMyVerification === 'function') window.loadMyVerification();
}

/* Gelen kutusu görüntülendiğinde bildirim işaretini kaldırır ve
   "son okundu" zamanını kullanıcı profiline yazar (cihazlar arası tutarlılık). */
window.markInboxAsSeen = async function () {
    if (!window.currentUser) return;

    window.lastInboxSeen = Date.now();

    /* Şu an gelen kutusunda görünen TÜM bildirimleri (teklif + fiyat + hasat)
       "görüldü" olarak işaretle. Sadece hâlâ geçerli olanlar saklanır;
       liste sınırsız büyümez. */
    const seen = {};
    (window.currentPendingOfferIds || []).forEach(id => { seen[window.notifKeyOffer(id)] = true; });
    if (typeof window.getPriceAlerts === 'function') {
        window.getPriceAlerts().forEach(a => { if (a.key) seen[a.key] = true; });
    }
    if (typeof window.getHarvestNotifications === 'function') {
        window.getHarvestNotifications().forEach(h => { if (h.key) seen[h.key] = true; });
    }
    (window.offerResultNotifs || []).forEach(n => { if (n.key) seen[n.key] = true; });
    (window.systemNotifs || []).forEach(n => { if (n.key) seen[n.key] = true; });
    window.seenNotifications = seen;

    if (window.userExtraData) {
        window.userExtraData.lastInboxSeen = window.lastInboxSeen;
        window.userExtraData.seenNotifications = seen;
    }

    window.pendingOffersCount = 0;
    window.harvestAlertCount = 0;
    window.priceAlertCount = 0;
    window.offerResultCount = 0;
    window.systemNotifCount = 0;
    window.updateNotificationBadge();

    try {
        await update(ref(db, 'users/' + window.currentUser.uid), {
            lastInboxSeen: window.lastInboxSeen,
            seenNotifications: Object.keys(seen).length ? seen : null
        });
    } catch (err) {
        console.warn('Okundu bilgisi kaydedilemedi:', err);
    }
};

window.openInboxTab = function() {
    if (!window.currentUser) {
        window.openAuthModal('login');
        return;
    }
    openAccountModal();
    switchAccountTab('offers');
};

function loadFavoriteListings() {
    const container = document.getElementById('tab-content-favorites');
    if (!container) return;
    const favIds = Object.keys(window.userExtraData.favorites || {});
    const favItems = favIds.map(id => window.findListing(id)).filter(Boolean);
    const missingFavs = favIds.filter(id => !window.findListing(id));
    if (missingFavs.length && !loadFavoriteListings._busy) {
        loadFavoriteListings._busy = true;
        window.fetchListingsByIds(missingFavs).then(() => {
            loadFavoriteListings._busy = false;
            if (missingFavs.some(id => window.findListing(id))) loadFavoriteListings();
        });
    }

    container.innerHTML = '';
    if (favItems.length === 0) {
        container.innerHTML = `<p class="text-xs text-gray-400 italic">Henüz favori ilanınız bulunmuyor.</p>`;
        return;
    }

    favItems.forEach(item => {
        const div = document.createElement('div');
        div.className = "flex justify-between items-center bg-lux-bg/40 p-2.5 rounded-xl border border-gray-200/60 text-xs";
        
        let primaryBtnText = item.listingType === 'hizmet' ? 'Teklif Al / İncele' : 'İncele';
        
        div.innerHTML = `
            <div class="flex items-center space-x-2">
                <img src="${escapeHtml(window.listingThumb(item))}" loading="lazy" class="w-10 h-10 rounded-lg object-cover">
                <div>
                    <span class="font-bold text-lux-dark block line-clamp-1">${escapeHtml(item.title)}</span>
                    <span class="text-[10px] text-gray-500">${item.price} TL • ${escapeHtml(window.getListingPlaceText(item))}</span>
                </div>
            </div>
            <button onclick="openDetailModal('${escapeHtml(item.id)}'); closeAccountModal();" class="bg-lux-dark text-white text-[10px] px-2.5 py-1 rounded whitespace-nowrap">${primaryBtnText}</button>
        `;
        container.appendChild(div);
    });
}

function getTimeAgo(timestamp) {
    if (!timestamp || isNaN(timestamp)) return 'Yeni';
    const diff = Date.now() - Number(timestamp);
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);

    if (minutes < 60) return `${minutes <= 1 ? 'Az önce' : minutes + ' dk önce'}`;
    if (hours < 24) return `${hours} saat önce`;
    if (days < 30) return `${days} gün önce`;
    return `${Math.floor(days / 30)} ay önce`;
}

/* Canlı Piyasa Endeksi'ndeki yükseliş/düşüş okunun görünür kalma süresi (2 hafta).
   Bu süre dolduktan sonra ok işareti kendiliğinden kaybolur; fiyat geçmişi silinmez. */
window.PRICE_TREND_VISIBLE_MS = 14 * 24 * 60 * 60 * 1000;

/* Bir ilanın SON fiyat değişimini döndürür.
   Değişim yoksa ya da üzerinden 2 haftadan fazla geçtiyse null döner. */
window.getRecentPriceTrend = function (item) {
    if (!item || !item.priceHistory || !item.priceHistory.length) return null;
    const last = item.priceHistory[item.priceHistory.length - 1];
    if (!last) return null;

    const oldPrice = Number(last.price);
    const newPrice = Number(item.price);
    if (!isFinite(oldPrice) || !isFinite(newPrice) || oldPrice === newPrice) return null;

    const changedAt = Number(last.date);
    // Tarihi olmayan eski kayıtlar için ok gösterilmez (süre hesaplanamaz).
    if (!changedAt || !isFinite(changedAt)) return null;
    if ((Date.now() - changedAt) > window.PRICE_TREND_VISIBLE_MS) return null;

    return { oldPrice: oldPrice, newPrice: newPrice, date: changedAt, isDrop: newPrice < oldPrice };
};

function updateMarqueeData() {
    const container = document.getElementById('marquee-container');
    if (!container) return;
    const items = window.listings || [];

    if (items.length === 0) {
        const brCountEmpty = (window.buyRequests || []).filter(r => (r.status || 'Açık') === 'Açık').length;
        container.innerHTML = `<div class="flex space-x-8 items-center px-4"><span class="font-bold text-lux-gold uppercase">Orontes İlan Fiyatları:</span><span>Sitede henüz aktif ilan bulunmuyor.</span>${brCountEmpty > 0 ? `<button onclick="window.goToSection('buyrequests-section')" class="bg-lux-gold text-lux-dark font-bold px-2.5 py-1 rounded-lg whitespace-nowrap">🤝 ${brCountEmpty} Aktif Alım Talebi</button>` : ''}</div>`;
        return;
    }

    const categories = [
        "Zeytin & Yağ", "Narenciye", "Salça & Sos", "Bakliyat & Hububat", 
        "Sebze & Sera", "Canlı Hayvan & Süt", "Fide & Tohum", "Nakliye & Lojistik",
        "El Sanatları", "Giyim & Aksesuar", "Ev Yapımı Ürünler", 
        "Tadilat & Tamirat", "Özel Ders", "Temizlik", "Tarım İşçiliği", "Diğer"
    ];

    let contentHTML = `<div class="flex space-x-4 items-center px-4 shrink-0">
        <span class="font-bold text-lux-gold uppercase flex items-center space-x-1 mr-2"><i class="fa-solid fa-chart-line"></i><span>Orontes İlan Fiyatları:</span></span>`;

    const openGbCount = (window.groupBuys || []).filter(g => (g.status || 'Açık') !== 'Kapandı').length;
    if (openGbCount > 0) {
        contentHTML += `<button onclick="window.goToSection('groupbuys-section')" title="Birlikte al kampanyaları" class="bg-lux-olive hover:bg-lux-dark text-white font-extrabold px-2.5 py-1 rounded-lg border border-lux-gold/30 cursor-pointer whitespace-nowrap transition flex items-center space-x-1">
            <span>👥</span><span>BİRLİKTE AL: ${openGbCount} Aktif Kampanya</span>
        </button>`;
    }

    const openBrCount = (window.buyRequests || []).filter(r => (r.status || 'Açık') === 'Açık').length;
    if (openBrCount > 0) {
        contentHTML += `<button onclick="window.goToSection('buyrequests-section')" title="Alıcıların açtığı alım talepleri" class="bg-lux-gold hover:bg-[#ad9868] text-lux-dark font-extrabold px-2.5 py-1 rounded-lg border border-lux-dark/20 cursor-pointer whitespace-nowrap transition flex items-center space-x-1">
            <span>🤝</span><span>ALICI ARIYOR: ${openBrCount} Aktif Alım Talebi</span>
        </button>`;
    }

    if (typeof window.getMarketAverages === 'function') {
        window.getMarketAverages(10).forEach(a => {
            const emoji = categoryEmojis[a.category] || '📦';
            contentHTML += `<button onclick="window.searchMarketProduct('${escapeHtml(a.searchWord)}')" title="Sitedeki ${a.count} ilanın ortalama fiyatı" class="hover:bg-lux-dark text-white font-medium px-2.5 py-1 rounded-lg bg-lux-dark/50 border border-lux-gold/30 cursor-pointer whitespace-nowrap transition flex items-center space-x-1">
                <span>${emoji}</span>
                <span><b>${escapeHtml(a.name)}</b> ort. <b class="text-lux-gold">${a.avg} TL</b>${a.unit ? ' / ' + escapeHtml(a.unit) : ''} <span class="text-lux-sage">(${a.count} ilan)</span></span>
            </button>`;
        });
    }

    categories.forEach(cat => {
        const catListings = items.filter(i => i.category === cat);
        if (catListings.length > 0) {
            let drops = 0; let rises = 0;
            catListings.forEach(i => {
                // Yalnızca son 2 hafta içindeki fiyat değişimleri oka dahil edilir
                const trend = window.getRecentPriceTrend(i);
                if (!trend) return;
                if (trend.isDrop) drops++;
                else rises++;
            });
            
            let trendIcon = '';
            if (drops > rises) trendIcon = '<i class="fa-solid fa-arrow-trend-down text-emerald-400 ml-1.5" title="Fiyatlar Düşüşte"></i>';
            else if (rises > drops) trendIcon = '<i class="fa-solid fa-arrow-trend-up text-red-400 ml-1.5" title="Fiyatlar Yükselişte"></i>';

            const emoji = categoryEmojis[cat] || '📦';
            contentHTML += `<button onclick="openCategoryDetailModal('${escapeHtml(cat)}')" class="hover:bg-lux-dark text-white font-medium px-2.5 py-1 rounded-lg bg-lux-dark/50 border border-lux-gold/30 cursor-pointer whitespace-nowrap transition flex items-center space-x-1">
                <span>${emoji}</span>
                <span><b>${escapeHtml(cat)}</b> (${catListings.length} İlan) ${trendIcon}</span>
            </button>`;
        }
    });

    contentHTML += `</div>`;
    container.innerHTML = contentHTML + contentHTML;
}

function openCategoryDetailModal(cat) {
    window.currentCategoryModalData = (window.listings || [])
        .filter(i => i.category === cat)
        .sort((a, b) => b.date - a.date);
    
    window.catModalCurrentPage = 1;
    
    const emoji = categoryEmojis[cat] || '📦';
    document.getElementById('cat-modal-title').innerText = `${emoji} ${cat} — İlanlar`;
    document.getElementById('cat-modal-sub').innerText = `${window.currentCategoryModalData.length} aktif ilan`;

    renderCategoryModalContent();
    document.getElementById('category-detail-modal').classList.remove('hidden');
}

function renderCategoryModalContent() {
    const content = document.getElementById('cat-modal-content');
    const paginationContainer = document.getElementById('cat-modal-pagination');
    if (!content) return;

    content.innerHTML = '';
    const items = window.currentCategoryModalData;

    if (items.length === 0) {
        content.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Bu kategoride henüz ilan yok.</p>`;
        if (paginationContainer) paginationContainer.innerHTML = '';
        return;
    }

    const startIndex = (window.catModalCurrentPage - 1) * window.catModalItemsPerPage;
    const paginatedItems = items.slice(startIndex, startIndex + window.catModalItemsPerPage);

    paginatedItems.forEach(item => {
        const emoji = categoryEmojis[item.category] || '📦';
        
        let priceHistoryBadge = '';
        if (item.priceHistory && item.priceHistory.length > 0) {
            const oldPrice = item.priceHistory[item.priceHistory.length - 1].price;
            const isDrop = item.price < oldPrice;
            priceHistoryBadge = `<div class="text-[9px] ${isDrop ? 'text-emerald-600 bg-emerald-100' : 'text-red-600 bg-red-100'} px-1.5 rounded mt-0.5 inline-block font-bold">
                <i class="fa-solid ${isDrop ? 'fa-arrow-trend-down' : 'fa-arrow-trend-up'}"></i> Eski: ${oldPrice}
            </div>`;
        }

        const div = document.createElement('div');
        div.className = "flex justify-between items-center bg-lux-bg/40 p-2.5 rounded-xl border border-gray-200/80 text-xs cursor-pointer hover:bg-lux-sage/20 transition mb-2";
        div.onclick = () => { closeCategoryDetailModal(); openDetailModal(item.id); };
        div.innerHTML = `
            <div class="min-w-0 pr-2">
                <span class="font-bold text-lux-dark block text-xs line-clamp-1">${emoji} ${escapeHtml(item.title)}</span>
                <span class="text-[10px] text-gray-500">${escapeHtml(item.seller || '')} · ${escapeHtml(window.getListingPlaceText(item))}${item.outsideHatay ? ' ⚠️' : ''}</span>
            </div>
            <div class="text-right shrink-0">
                <span class="font-extrabold text-emerald-700 text-sm">${item.price} TL</span>
                <span class="text-[9px] text-gray-400 block">${escapeHtml(item.unit || '')}</span>
                ${priceHistoryBadge}
            </div>
        `;
        content.appendChild(div);
    });

    renderCategoryModalPaginationControls();
}

function renderCategoryModalPaginationControls() {
    const container = document.getElementById('cat-modal-pagination');
    if (!container) return;
    
    const totalPages = Math.ceil(window.currentCategoryModalData.length / window.catModalItemsPerPage);
    if (totalPages <= 1) { container.innerHTML = ''; return; }

    let html = `<button onclick="changeCategoryModalPage(${window.catModalCurrentPage - 1})" ${window.catModalCurrentPage === 1 ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg border bg-white text-xs disabled:opacity-40"><i class="fa-solid fa-chevron-left"></i></button>`;
    for (let i = 1; i <= totalPages; i++) {
        html += `<button onclick="changeCategoryModalPage(${i})" class="px-2.5 py-1 rounded-lg text-xs font-bold ${i === window.catModalCurrentPage ? 'bg-lux-dark text-white' : 'bg-white border text-gray-700'}">${i}</button>`;
    }
    html += `<button onclick="changeCategoryModalPage(${window.catModalCurrentPage + 1})" ${window.catModalCurrentPage === totalPages ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg border bg-white text-xs disabled:opacity-40"><i class="fa-solid fa-chevron-right"></i></button>`;
    container.innerHTML = html;
}

window.changeCategoryModalPage = function(page) {
    const totalPages = Math.max(1, Math.ceil(window.currentCategoryModalData.length / window.catModalItemsPerPage));
    window.catModalCurrentPage = Math.min(Math.max(1, page), totalPages);
    renderCategoryModalContent();
};

function closeCategoryDetailModal() {
    const modal = document.getElementById('category-detail-modal');
    if (modal) modal.classList.add('hidden');
}

function openAccountModal() {
    if (!window.currentUser) return;

    const name = window.userExtraData.username || window.currentUser.displayName || window.currentUser.email.split('@')[0];
    document.getElementById('account-username').innerText = name;
    document.getElementById('account-email').innerText = window.currentUser.email;
    
    const avatarImg = document.getElementById('account-avatar-img');
    const avatarText = document.getElementById('account-avatar-text');
    const settingsPreview = document.getElementById('settings-avatar-preview');
    const settingsPlaceholder = document.getElementById('settings-avatar-placeholder');
    
    if (window.userExtraData.avatar) {
        if (avatarImg) { avatarImg.src = window.userExtraData.avatar; avatarImg.classList.remove('hidden'); }
        if (avatarText) avatarText.classList.add('hidden');
        
        if (settingsPreview) { settingsPreview.src = window.userExtraData.avatar; settingsPreview.classList.remove('hidden'); }
        if (settingsPlaceholder) settingsPlaceholder.classList.add('hidden');
    } else {
        if (avatarImg) { avatarImg.src = ''; avatarImg.classList.add('hidden'); }
        if (avatarText) { avatarText.innerText = name.charAt(0).toUpperCase(); avatarText.classList.remove('hidden'); }
        
        if (settingsPreview) { settingsPreview.src = ''; settingsPreview.classList.add('hidden'); }
        if (settingsPlaceholder) settingsPlaceholder.classList.remove('hidden');
    }

    document.getElementById('update-username').value = name;
    document.getElementById('update-phone').value = window.userExtraData.phone || '';
    document.getElementById('update-new-password').value = '';
    document.getElementById('update-current-password').value = '';

    switchAccountTab('listings');

    window.renderMyListingsTab();
    window.fetchMyListings().then(() => {
        const modal = document.getElementById('account-modal');
        if (modal && !modal.classList.contains('hidden')) window.renderMyListingsTab();
    });

    document.getElementById('account-modal').classList.remove('hidden');
}

window.renderMyListingsTab = function () {
    if (!window.currentUser) return;
    const myListingsContainer = document.getElementById('tab-content-listings');
    const myMap = {};
    Object.values(window.extraListings || {}).forEach(l => { if (l.uid === window.currentUser.uid) myMap[l.id] = l; });
    (window.listings || []).forEach(l => { if (l.uid === window.currentUser.uid) myMap[l.id] = l; });
    const myListings = Object.values(myMap).sort((a, b) => (b.date || 0) - (a.date || 0));

    myListingsContainer.innerHTML = '';
    if (myListings.length === 0) {
        myListingsContainer.innerHTML = `<p class="text-xs text-gray-400 italic">Henüz verdiğiniz bir ilan bulunmuyor.</p>`;
    } else {
        myListings.forEach(item => {
            const row = document.createElement('div');
            row.className = "flex justify-between items-center bg-lux-bg/40 p-2.5 rounded-xl border border-gray-200/60 text-xs";
            row.innerHTML = `
                <div class="flex items-center space-x-2 min-w-0">
                    <img src="${escapeHtml(window.listingThumb(item))}" loading="lazy" class="w-10 h-10 rounded-lg object-cover${item.soldOut ? ' grayscale opacity-60' : ''}">
                    <div class="min-w-0">
                        <span class="font-bold text-lux-dark block line-clamp-1">${escapeHtml(item.title)}</span>
                        <span class="text-[10px] text-gray-500">${item.price} TL • ${escapeHtml(window.getListingPlaceText(item))}${item.soldOut ? ' • <b class="text-gray-700">📦 Stok bitti</b>' : ''}</span>
                        ${window.getStaleNoticeHtml(item)}
                    </div>
                </div>
                <div class="flex space-x-1 flex-shrink-0">
                    <button onclick="window.toggleSoldOut('${escapeHtml(item.id)}')" title="${item.soldOut ? 'Stoğa geri al' : 'Stok bitti olarak işaretle'}" class="${item.soldOut ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-200 text-gray-700'} text-[10px] px-2 py-1 rounded font-semibold">${item.soldOut ? '↩️ Stokta' : '📦 Bitti'}</button>
                    <button onclick="openDetailModal('${escapeHtml(item.id)}'); closeAccountModal();" class="bg-lux-dark text-white text-[10px] px-2 py-1 rounded">İncele</button>
                    <button onclick="deleteCurrentListing('${escapeHtml(item.id)}')" class="bg-red-100 text-red-600 text-[10px] px-2 py-1 rounded"><i class="fa-solid fa-trash-can"></i></button>
                </div>
            `;
            myListingsContainer.appendChild(row);
        });
    }

};

function closeAccountModal() { document.getElementById('account-modal').classList.add('hidden'); }

function openFormModal() { 
    if (!window.currentUser) {
        window.showToast("İlan eklemek için önce giriş yapmalısınız.", "warning");
        openAuthModal('login');
        return;
    }
    const addForm = document.getElementById('add-listing-form');
    if (addForm) addForm.reset();
    document.getElementById('edit-listing-id').value = '';
    document.getElementById('form-lat').value = '';
    document.getElementById('form-lng').value = '';
    document.getElementById('form-address').value = '';
    if (document.getElementById('form-neighborhood')) document.getElementById('form-neighborhood').value = '';
    if (document.getElementById('form-harvest-date')) document.getElementById('form-harvest-date').value = '';
    if (document.getElementById('form-producer-story')) document.getElementById('form-producer-story').value = '';
    if (document.getElementById('form-video-url')) document.getElementById('form-video-url').value = '';
    if (document.getElementById('form-accepts-subscription')) document.getElementById('form-accepts-subscription').checked = false;
    
    const lTypeEl = document.getElementById('form-listing-type');
    if(lTypeEl) lTypeEl.value = 'tarim';
    
    if(typeof window.filterCategoryOptions === 'function') window.filterCategoryOptions();

    const customEl = document.getElementById('form-customizable');
    if(customEl) customEl.checked = false;

    window.locationOutsideHatay = null;
    const owBanner = document.getElementById('outside-hatay-warning');
    if (owBanner) owBanner.classList.add('hidden');
    document.getElementById('form-modal-title').innerText = "Ücretsiz İlan Oluştur";
    
    const sellerInput = document.getElementById('form-seller');
    const phoneInput = document.getElementById('form-phone');
    
    const latestName = window.userExtraData.username || window.currentUser.displayName || window.currentUser.email.split('@')[0];
    const latestPhone = window.userExtraData.phone || '';

    if (sellerInput) sellerInput.value = latestName;
    if (phoneInput) phoneInput.value = latestPhone;
    
    const bType = document.getElementById('form-business-type');
    if (bType) bType.value = 'Üretici';
    const minOrd = document.getElementById('form-min-order');
    if (minOrd) minOrd.value = '';
    
    window.toggleDynamicFields(); 
    if (typeof window.restoreListingDraft === 'function') window.restoreListingDraft();
    document.getElementById('form-modal').classList.remove('hidden'); 
    
    setTimeout(() => {
        initFormMap(null, null, document.getElementById('form-district').value);
    }, 200);
}

function openFormModalForEdit() {
    const item = window.findListing(window.activeListingId);
    if (!item) return;

    document.getElementById('edit-listing-id').value = item.id;
    const editFileInput = document.getElementById('form-file');
    if (editFileInput) editFileInput.value = '';
    document.getElementById('form-modal-title').innerText = "İlanı Düzenle";
    document.getElementById('form-title').value = item.title;
    
    const lTypeEl = document.getElementById('form-listing-type');
    if(lTypeEl) lTypeEl.value = item.listingType || 'tarim';
    
    if(typeof window.filterCategoryOptions === 'function') window.filterCategoryOptions();
    
    document.getElementById('form-category').value = item.category;

    const customEl = document.getElementById('form-customizable');
    if(customEl) customEl.checked = item.isCustomizable || false;

    if (document.getElementById('form-harvest-date')) document.getElementById('form-harvest-date').value = item.harvestDate || '';
    if (document.getElementById('form-producer-story')) document.getElementById('form-producer-story').value = item.producerStory || '';
    if (document.getElementById('form-video-url')) document.getElementById('form-video-url').value = item.videoUrl || '';
    if (document.getElementById('form-accepts-subscription')) document.getElementById('form-accepts-subscription').checked = item.acceptsSubscription || false;

    document.getElementById('form-district').value = item.district;
    if (document.getElementById('form-neighborhood')) document.getElementById('form-neighborhood').value = item.neighborhood || '';
    document.getElementById('form-address').value = item.address || '';
    window.locationOutsideHatay = item.outsideHatay ? { province: item.realProvince, district: item.realDistrict } : null;
    const editOwBanner = document.getElementById('outside-hatay-warning');
    if (item.outsideHatay) {
        editOwBanner.innerText = `⚠️ Dikkat: Bu konum Hatay dışında görünüyor — ${item.realProvince || ''}${item.realDistrict ? ' / ' + item.realDistrict : ''}.`;
        editOwBanner.classList.remove('hidden');
    } else {
        editOwBanner.classList.add('hidden');
    }
    document.getElementById('form-lat').value = item.lat || '';
    document.getElementById('form-lng').value = item.lng || '';
    document.getElementById('form-price').value = item.price;
    document.getElementById('form-unit').value = item.unit || '';
    document.getElementById('form-seller').value = item.seller;
    document.getElementById('form-phone').value = item.phone;
    document.getElementById('form-desc').value = item.desc || '';
    document.getElementById('form-image').value = window.hasRealImage(item) ? item.image : '';
    document.getElementById('form-urgent').checked = item.isUrgent || false;
    document.getElementById('form-discount').checked = item.isDiscount || false;
    
    const bType = document.getElementById('form-business-type');
    if (bType) bType.value = item.businessType || 'Üretici';
    
    const minOrd = document.getElementById('form-min-order');
    if (minOrd) minOrd.value = item.minOrderQty || '';
    
    window.toggleDynamicFields(); 

    document.getElementById('detail-modal').classList.add('hidden');
    document.getElementById('form-modal').classList.remove('hidden');

    setTimeout(() => {
        initFormMap(item.lat, item.lng, item.district);
    }, 200);
}

function openAuthModal(mode) {
    document.getElementById('auth-mode').value = mode;
    const regFields = document.getElementById('register-fields-box');
    if (mode === 'login') {
        document.getElementById('auth-modal-title').innerText = "Giriş Yap";
        document.getElementById('auth-submit-btn').innerText = "Giriş Yap";
        document.getElementById('auth-switch-btn').innerText = "Hesabın yok mu? Kayıt Ol";
        if (regFields) regFields.classList.add('hidden');
    } else {
        document.getElementById('auth-modal-title').innerText = "Kayıt Ol";
        document.getElementById('auth-submit-btn').innerText = "Kayıt Ol";
        document.getElementById('auth-switch-btn').innerText = "Zaten hesabın var mı? Giriş Yap";
        if (regFields) regFields.classList.remove('hidden');
    }
    document.getElementById('auth-modal').classList.remove('hidden');
}

function closeAuthModal() {
    document.getElementById('auth-modal').classList.add('hidden');
    /* Doğrulanmamış e-postayla açılmış oturum arka planda açık kalmasın */
    if (auth.currentUser && !auth.currentUser.emailVerified) { signOut(auth).catch(() => {}); }
}
window.toggleAuthMode = function() { 
    const currentMode = document.getElementById('auth-mode').value;
    const targetMode = currentMode === 'login' ? 'register' : 'login';
    
    document.getElementById('auth-username').value = '';
    document.getElementById('auth-phone').value = '';
    document.getElementById('auth-email').value = '';
    document.getElementById('auth-password').value = '';
    const termsBoxReset = document.getElementById('auth-terms');
    if (termsBoxReset) termsBoxReset.checked = false;
    
    const resendBtn = document.getElementById('resend-verification-btn');
    if (resendBtn) resendBtn.classList.add('hidden');
    
    openAuthModal(targetMode);
};

function openTermsModal() { document.getElementById('terms-modal').classList.remove('hidden'); }
function closeTermsModal() { document.getElementById('terms-modal').classList.add('hidden'); }

function openReportModal() { 
    if(!window.currentUser) {
        window.showToast("Şikayet bildirimi için giriş yapmalısınız.", "warning");
        openAuthModal('login');
        return;
    }
    if (!window.activeListingId) {
        window.showToast("Şikayet edilecek ilan seçilmedi.", "warning");
        return;
    }

    const item = window.findListing(window.activeListingId);
    if (item && item.uid === window.currentUser.uid) {
        window.showToast("Kendi ilanınızı şikayet edemezsiniz.", "warning");
        return;
    }

    const reasonEl = document.getElementById('report-reason');
    const noteEl = document.getElementById('report-note');
    if (reasonEl) reasonEl.value = '';
    if (noteEl) noteEl.value = '';

    document.getElementById('report-modal').classList.remove('hidden'); 
}
function closeReportModal() { document.getElementById('report-modal').classList.add('hidden'); }

/* Şikayet kaydı, yönetici panelinde incelenebilmesi için
   ilan ve bildiren kişi bilgileriyle birlikte "Yeni" durumunda açılır. */
async function handleReportSubmit(e) {
    e.preventDefault();

    if (!window.currentUser) {
        window.showToast("Şikayet bildirimi için giriş yapmalısınız.", "warning");
        openAuthModal('login');
        return;
    }

    const listingId = window.activeListingId;
    if (!listingId) {
        window.showToast("Şikayet edilecek ilan bulunamadı.", "warning");
        return;
    }

    const reason = document.getElementById('report-reason').value;
    if (!reason) {
        window.showToast("Lütfen şikayet nedenini seçin.", "warning");
        return;
    }

    const item = window.findListing(listingId) || null;
    if (item && item.uid === window.currentUser.uid) {
        window.showToast("Kendi ilanınızı şikayet edemezsiniz.", "warning");
        return;
    }

    const btn = document.getElementById('report-btn');
    const originalText = btn ? btn.innerText : '';
    if (btn) { btn.disabled = true; btn.innerText = "Gönderiliyor..."; }

    try {
        await push(ref(db, 'reports'), {
            listingId: listingId,
            listingTitle: item ? (item.title || null) : null,
            listingOwnerUid: item ? (item.uid || null) : null,
            listingOwnerName: item ? (item.seller || null) : null,
            reporterUid: window.currentUser.uid,
            reporterName: window.userExtraData.username || window.currentUser.displayName || null,
            reporterEmail: window.currentUser.email || null,
            reporterPhone: window.userExtraData.phone || null,
            reason: reason,
            note: document.getElementById('report-note').value.trim() || null,
            status: window.REPORT_STATUS ? window.REPORT_STATUS.NEW : 'Yeni',
            adminNote: null,
            date: Date.now()
        });
        window.showToast("✅ Şikayetiniz yönetici onayına iletildi. İnceleme sonrası gerekli işlem yapılacaktır.", "success");
        closeReportModal();
    } catch(err) {
        console.error('Şikayet gönderilemedi:', err);
        window.showToast("Şikayet gönderilemedi: " + (err && err.message ? err.message : 'Bilinmeyen hata'), "error");
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = originalText || "Gönder"; }
    }
}

function renderListings() {
    const grid = document.getElementById('listings-grid');
    if (!grid) return;
    const items = window.filteredListings || [];
    grid.classList.toggle('list-mode', window.currentViewMode === 'list');
    grid.className = window.currentViewMode === 'list'
        ? 'list-mode'
        : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5';
    
    const countEl = document.getElementById('total-count');
    if (countEl) countEl.innerText = `${items.length} ${window.orontesT('list.found', 'İlan/Hizmet Bulundu')}`;
    grid.innerHTML = '';

    if (items.length === 0 && !window.listingsLoaded) {
        if (typeof window.renderListingSkeleton === 'function') window.renderListingSkeleton(grid);
        const pagC = document.getElementById('pagination-container');
        if (pagC) pagC.innerHTML = '';
        return;
    }

    if (items.length === 0) {
        grid.innerHTML = window.verifiedOnlyFilter
            ? `<div class="col-span-full text-center py-16 bg-white rounded-2xl border border-gray-200 text-gray-500 text-xs">
                <i class="fa-solid fa-circle-check text-lux-gold text-xl block mb-2"></i>
                Bu kriterlere uyan doğrulanmış üretici ilanı bulunamadı.
                <button onclick="window.toggleVerifiedOnly()" class="block mx-auto mt-3 bg-lux-bg hover:bg-lux-sage/30 text-lux-dark font-semibold px-3 py-1.5 rounded-lg text-[11px] transition">Tüm ilanları göster</button>
               </div>`
            : `<div class="col-span-full text-center py-14 bg-white rounded-2xl border border-gray-200 text-gray-400 text-xs px-4">
                ${window.orontesT('list.empty', 'Aradığınız kriterlere uygun sonuç bulunamadı.')}
                <p class="text-gray-500 font-semibold mt-3">Aradığını bulamadın mı? Alım talebi aç, üreticiler sana ulaşsın.</p>
                <button onclick="window.openBuyRequestFromSearch()" class="block mx-auto mt-2.5 bg-lux-gold hover:bg-[#ad9868] text-lux-dark font-bold px-4 py-2 rounded-xl text-xs transition">🤝 Alım Talebi Aç</button>
               </div>`;
        const pagContainer = document.getElementById('pagination-container');
        if (pagContainer) pagContainer.innerHTML = '';
        return;
    }

    // Stoğu biten ilanlar listenin sonuna
    const orderedItems = items.filter(i => !i.soldOut).concat(items.filter(i => i.soldOut));
    const startIndex = (window.currentPage - 1) * window.itemsPerPage;
    const paginatedItems = orderedItems.slice(startIndex, startIndex + window.itemsPerPage);

    paginatedItems.forEach(item => {
        const card = document.createElement('div');

        let cardStyle = 'border border-gray-200/70';
        if (item.isUrgent) cardStyle = 'border-[1.5px] border-red-500 shadow-sm';

        const isFav = window.userExtraData.favorites && window.userExtraData.favorites[item.id];
        const emoji = categoryEmojis[item.category] || '📦';

        let priceHistoryBadge = '';
        if (item.priceHistory && item.priceHistory.length > 0) {
            const oldPrice = item.priceHistory[item.priceHistory.length - 1].price;
            const isDrop = item.price < oldPrice;
            priceHistoryBadge = `<div class="text-[9px] ${isDrop ? 'text-emerald-500' : 'text-red-500'} font-bold flex items-center mt-1">
                <i class="fa-solid ${isDrop ? 'fa-arrow-trend-down' : 'fa-arrow-trend-up'} mr-1"></i> Eski: ${oldPrice}
            </div>`;
        }
        
        let primaryBtnText = item.listingType === 'hizmet'
            ? window.orontesT('card.getOffer', 'Teklif Al')
            : window.orontesT('card.review', 'İncele');

        card.className = `bg-white rounded-2xl overflow-hidden hover:shadow-lg transition-all duration-300 ${window.currentViewMode === 'list' ? 'flex flex-row' : 'flex flex-col justify-between'} ${cardStyle}${item.soldOut ? ' listing-sold-out' : ''}`;
        card.innerHTML = `
            <div>
                <div class="listing-card-image relative h-44 overflow-hidden bg-lux-bg/50">
                    <img src="${escapeHtml(window.listingThumb(item))}" loading="lazy" class="w-full h-full object-cover">
                    <button onclick="toggleFavorite('${escapeHtml(item.id)}')" class="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-white/80 backdrop-blur-sm ${isFav ? 'text-red-600' : 'text-gray-400'} flex items-center justify-center text-xs shadow transition">
                        <i class="fa-solid fa-heart"></i>
                    </button>
                    <!-- Görsel üzerinde yalnızca doğrulanmış üretici rozeti -->
                    <div class="card-verified-slot absolute top-2.5 left-2.5">
                        ${typeof window.getVerifiedCardBadge === 'function' ? window.getVerifiedCardBadge(item.uid) : ''}
                    </div>
                    ${item.soldOut ? '<div class="absolute bottom-2.5 left-2.5 bg-gray-800/85 text-white text-[10px] font-bold px-2 py-1 rounded-lg">📦 Stok bitti</div>' : ''}
                </div>
                <div class="p-3.5">
                    <div class="flex justify-between items-center text-[10px] text-gray-400 mb-1">
                        <span class="truncate pr-1"><i class="fa-solid fa-location-dot text-lux-gold"></i> ${escapeHtml(window.getListingPlaceText(item))}${item.outsideHatay ? ' ⚠️' : ''}${window.nearbyModeActive && item._distanceKm !== null && item._distanceKm !== undefined ? ` · ${item._distanceKm.toFixed(1)} km` : ''}</span>
                        <span class="text-gray-400 text-[9px]"><i class="fa-regular fa-clock mr-0.5"></i>${getTimeAgo(item.date)}</span>
                    </div>
                    <h3 onclick="openDetailModal('${escapeHtml(item.id)}')" class="font-bold text-lux-dark text-xs hover:text-lux-olive cursor-pointer line-clamp-2 mb-1.5">${emoji} ${escapeHtml(item.title)}</h3>
                    ${item.seller ? `<p class="text-[10px] text-gray-500 line-clamp-1" title="${escapeHtml(item.seller)}"><i class="fa-solid fa-user text-lux-olive mr-0.5"></i>${escapeHtml(item.seller)}</p>` : ''}
                    ${typeof window.getListingChipsHtml === 'function' ? window.getListingChipsHtml(item) : ''}
                </div>
            </div>
            <div class="px-3.5 pb-3.5">
                <div class="flex justify-between items-end border-t border-gray-100 pt-2.5">
                    <div>
                        <span class="text-[9px] text-gray-400 block">${escapeHtml(item.unit || 'Fiyat')}</span>
                        <span class="text-base font-bold text-lux-dark">${item.price} TL</span>
                        ${priceHistoryBadge}
                        ${item.isDiscount ? '<span class="inline-block mt-1 bg-emerald-600 text-white font-bold text-[9px] px-1.5 py-0.5 rounded">🏷️ İndirimli</span>' : ''}
                        ${item.businessType === 'Toptancı' && item.minOrderQty ? `<span class="text-[9px] text-lux-olive font-semibold block mt-0.5">Min. sipariş: ${escapeHtml(item.minOrderQty)}</span>` : ''}
                    </div>
                    <div class="flex items-center gap-1.5">
                        ${window.getCardWhatsAppHtml(item)}
                        <button onclick="openDetailModal('${escapeHtml(item.id)}')" class="text-[11px] bg-lux-bg hover:bg-lux-sage/30 text-lux-dark font-semibold px-2.5 py-1.5 rounded-lg transition">${primaryBtnText}</button>
                    </div>
                </div>
            </div>
        `;
        window.makeCardClickable(card, () => openDetailModal(item.id));
        grid.appendChild(card);
    });

    renderPaginationControls(items.length);
}

/* Kartın boş bir yerine basınca detay açılsın (butonlar, linkler ve kendi tıklaması olan öğeler hariç) */
window.makeCardClickable = function (card, open) {
    card.classList.add('cursor-pointer');
    card.addEventListener('click', (e) => {
        if (e.target.closest('button, a, input, select, textarea, label, [onclick]')) return;
        const sel = window.getSelection ? String(window.getSelection()) : '';
        if (sel.length > 0) return;
        open();
    });
};

function renderPaginationControls(totalItems) {
    const container = document.getElementById('pagination-container');
    if (!container) return;
    const totalPages = Math.ceil(totalItems / window.itemsPerPage);
    if (totalPages <= 1) { container.innerHTML = ''; return; }

    let html = `<button onclick="changePage(${window.currentPage - 1})" ${window.currentPage === 1 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border bg-white text-xs disabled:opacity-40"><i class="fa-solid fa-chevron-left"></i></button>`;
    for (let i = 1; i <= totalPages; i++) {
        html += `<button onclick="changePage(${i})" class="px-3 py-1 rounded-lg text-xs font-bold ${i === window.currentPage ? 'bg-lux-dark text-white' : 'bg-white border text-gray-700'}">${i}</button>`;
    }
    html += `<button onclick="changePage(${window.currentPage + 1})" ${window.currentPage === totalPages ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border bg-white text-xs disabled:opacity-40"><i class="fa-solid fa-chevron-right"></i></button>`;
    container.innerHTML = html;
}

function changePage(page) {
    const totalPages = Math.max(1, Math.ceil((window.filteredListings || []).length / window.itemsPerPage));
    window.currentPage = Math.min(Math.max(1, page), totalPages);
    renderListings();
    window.scrollTo({ top: 400, behavior: 'smooth' });
}

window.haversineKm = function(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat/2) ** 2 + Math.cos(lat1 * Math.PI/180) * Math.cos(lat2 * Math.PI/180) * Math.sin(dLng/2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
};

window.nearbyModeActive = false;
window.userGeoLocation = null;

window.toggleNearbyMode = function() {
    const btn = document.getElementById('nearby-btn');
    if (window.nearbyModeActive) {
        window.nearbyModeActive = false;
        if (btn) btn.className = "bg-lux-bg hover:bg-gray-200 text-gray-600 px-3 py-2 rounded-xl transition text-xs";
        window.filterListings();
        return;
    }
    if (!navigator.geolocation) {
        window.showToast("Tarayıcınız konum özelliğini desteklemiyor.", "error");
        return;
    }
    if (btn) btn.disabled = true;
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            window.userGeoLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            window.nearbyModeActive = true;
            if (btn) {
                btn.disabled = false;
                btn.className = "bg-lux-dark text-white px-3 py-2 rounded-xl transition text-xs";
            }
            window.filterListings();
        },
        (err) => {
            if (btn) btn.disabled = false;
            window.showToast("Konumunuza erişilemedi. Tarayıcı izinlerini kontrol edin.", "error");
        },
        { enableHighAccuracy: false, timeout: 8000 }
    );
};

function resetAllFilters() {
    const searchEl = document.getElementById('search-input');
    const catEl = document.getElementById('category-filter');
    const distEl = document.getElementById('district-filter');
    const sortEl = document.getElementById('sort-filter');
    const minEl = document.getElementById('min-price-filter');
    const maxEl = document.getElementById('max-price-filter');

    if (searchEl) searchEl.value = '';
    if (catEl) catEl.value = '';
    if (distEl) distEl.value = '';
    if (sortEl) sortEl.value = 'newest';
    if (minEl) minEl.value = '';
    if (maxEl) maxEl.value = '';

    window.nearbyModeActive = false;
    const nearbyBtn = document.getElementById('nearby-btn');
    if (nearbyBtn) nearbyBtn.className = "bg-lux-bg hover:bg-gray-200 text-gray-600 px-3 py-2 rounded-xl transition text-xs";

    window.verifiedOnlyFilter = false;
    if (typeof window.renderVerifiedToggle === 'function') window.renderVerifiedToggle();

    window.filterListings();
}

function setViewMode(mode) { window.currentViewMode = mode; renderListings(); }
function closeFormModal() { document.getElementById('form-modal').classList.add('hidden'); }
function closeDetailModal() { document.getElementById('detail-modal').classList.add('hidden'); window.activeListingId = null; }

function openDetailModal(id) {
    const item = window.findListing(id);
    if (!item) { if (id) window.openMissingListing(id); return; }

    window.activeListingId = id;
    window.activeSellerUid = item.uid;
    document.getElementById('detail-img').src = window.listingImage(item);
    if (!window.hasRealImage(item) && item.hasFullImage) {
        window.loadFullImage(item).then((src) => {
            if (src && window.activeListingId === item.id) document.getElementById('detail-img').src = src;
        });
    }
    document.getElementById('detail-title').innerText = item.title;
    document.getElementById('detail-category').innerText = item.category;
    
    document.getElementById('detail-time-badge').innerText = getTimeAgo(item.date);
    const locationPrefix = item.outsideHatay ? '' : 'Hatay / ';
    document.getElementById('detail-location').innerHTML = `<i class="fa-solid fa-location-dot text-lux-gold"></i> ${locationPrefix}${escapeHtml(window.getListingPlaceText(item))}${item.address ? ` · ${escapeHtml(item.address)}` : ''}`;
    
    let priceHTML = `${item.price} TL`;
    if (item.priceHistory && item.priceHistory.length > 0) {
        const oldPrice = item.priceHistory[item.priceHistory.length - 1].price;
        const isDrop = item.price < oldPrice;
        priceHTML += `
            <div class="text-[11px] font-bold ${isDrop ? 'text-emerald-500 bg-emerald-50' : 'text-red-500 bg-red-50'} inline-flex items-center gap-1.5 px-2 py-1 rounded-lg ml-3 shadow-sm border border-gray-100">
                <i class="fa-solid ${isDrop ? 'fa-arrow-trend-down' : 'fa-arrow-trend-up'}"></i>
                <span>Eski: ${oldPrice} TL</span>
            </div>
        `;
    }
    document.getElementById('detail-price').innerHTML = priceHTML;
    document.getElementById('detail-unit').innerText = item.unit ? `/ ${item.unit}` : '';
    document.getElementById('detail-desc').innerText = item.desc || "Açıklama girilmedi.";
    document.getElementById('detail-seller').innerText = item.seller;

    const wholesaleBox = document.getElementById('detail-wholesale-box');
    if (item.businessType === 'Toptancı' && item.minOrderQty) {
        document.getElementById('detail-min-order').innerText = item.minOrderQty;
        wholesaleBox.classList.remove('hidden');
    } else {
        wholesaleBox.classList.add('hidden');
    }

    const customBox = document.getElementById('detail-custom-box');
    if (customBox) {
        if (item.isCustomizable) {
            customBox.classList.remove('hidden');
        } else {
            customBox.classList.add('hidden');
        }
    }
    
    const harvestBox = document.getElementById('detail-harvest-box');
    const harvestText = document.getElementById('detail-harvest-date');
    if (harvestBox && harvestText) {
        if (item.harvestDate) {
            harvestText.innerText = item.harvestDate;
            harvestBox.classList.remove('hidden');
        } else {
            harvestBox.classList.add('hidden');
        }
    }

    if (typeof window.renderProducerStory === 'function') window.renderProducerStory(item);
    if (typeof window.setupDetailExtras === 'function') window.setupDetailExtras(item);

    const outsideBox = document.getElementById('detail-outside-hatay-box');
    if (item.outsideHatay) {
        const cityPart = item.realProvince ? `${item.realProvince} şehrinde` : 'Hatay dışında bir şehirde';
        const districtPart = item.realDistrict ? `, ${item.realDistrict} ilçesinde` : '';
        document.getElementById('detail-outside-hatay-text').innerText = `Bu kayıt Hatay dışında — ${cityPart}${districtPart} bulunuyor.`;
        outsideBox.classList.remove('hidden');
    } else {
        outsideBox.classList.add('hidden');
    }

    const detailWhatsAppBtn = document.getElementById('detail-whatsapp'); 
    let cleanPhone = item.phone ? item.phone.replace(/[^0-9]/g, '') : '';
    if (cleanPhone.startsWith('0')) cleanPhone = cleanPhone.substring(1);
    
    if (item.listingType === 'hizmet' && detailWhatsAppBtn) {
        detailWhatsAppBtn.innerHTML = `<i class="fa-solid fa-clipboard-list mr-1"></i> <span>Ücretsiz Keşif / Teklif</span>`;
        detailWhatsAppBtn.onclick = (e) => {
            e.preventDefault();
            const noteInput = document.getElementById('offer-note-input');
            if (noteInput) {
                noteInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
                noteInput.focus();
                window.showToast("Lütfen keşif talebi veya teklif almak için notunuzu ekleyip gönderin.", "success");
            }
        };
        detailWhatsAppBtn.href = "#";
        detailWhatsAppBtn.target = "_self";
        detailWhatsAppBtn.className = "bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg font-semibold text-xs transition flex items-center space-x-1 shadow-sm";
    } else if (detailWhatsAppBtn) {
        const waMsg = `Merhaba ${item.seller || ''}, sisteminizdeki "${item.title || ''}" ilanınız/hizmetiniz hakkında görüşmek istiyorum.`;
        detailWhatsAppBtn.href = `https://wa.me/90${cleanPhone}?text=${encodeURIComponent(waMsg)}`;
        detailWhatsAppBtn.target = "_blank";
        detailWhatsAppBtn.dataset.contactKind = 'ilan';
        detailWhatsAppBtn.dataset.contactId = item.id;
        detailWhatsAppBtn.dataset.contactCategory = item.category || '';
        detailWhatsAppBtn.innerHTML = `<i class="fa-brands fa-whatsapp text-sm"></i> <span>İletişim</span>`;
        detailWhatsAppBtn.className = "bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg font-semibold text-xs transition flex items-center space-x-1 shadow-sm";
        detailWhatsAppBtn.onclick = null;
    }

    window.loadSellerProfileBox(item.uid);

    const deleteBtn = document.getElementById('delete-btn');
    const statsEl = document.getElementById('detail-contact-stats');
    if (statsEl) {
        statsEl.classList.add('hidden');
        if (window.currentUser && item.uid === window.currentUser.uid) {
            get(ref(db, `listingStats/${item.id}/whatsapp`)).then((snap) => {
                if (window.activeListingId !== item.id) return;
                const n = Number(snap.val()) || 0;
                statsEl.innerText = n ? `📞 Bu ilan için ${n} kişi WhatsApp'tan ulaştı` : "📞 Henüz WhatsApp'tan ulaşan olmadı";
                statsEl.classList.remove('hidden');
            }).catch(() => {});
        }
    }
    const editBtn = document.getElementById('edit-btn');
    if (window.currentUser && item.uid === window.currentUser.uid) {
        deleteBtn.classList.remove('hidden');
        editBtn.classList.remove('hidden');
    } else {
        deleteBtn.classList.add('hidden');
        editBtn.classList.add('hidden');
    }

    updateFavBtnStyle(id);
    if (typeof window.renderDetailImprovements === 'function') window.renderDetailImprovements(item);
    document.getElementById('detail-modal').classList.remove('hidden');

    setTimeout(() => { renderMap(item.lat, item.lng, item.district); }, 200);
}

window.openFormModal = openFormModal;
window.closeFormModal = closeFormModal;
window.openAuthModal = openAuthModal;
window.closeAuthModal = closeAuthModal;
window.toggleAuthMode = toggleAuthMode;
window.openAccountModal = openAccountModal;
window.closeAccountModal = closeAccountModal;
window.switchAccountTab = switchAccountTab;
window.openTermsModal = openTermsModal;
window.closeTermsModal = closeTermsModal;
window.openReportModal = openReportModal;
window.closeReportModal = closeReportModal;
window.handleReportSubmit = handleReportSubmit;
window.openFormModalForEdit = openFormModalForEdit;
window.setViewMode = setViewMode;
window.changePage = changePage;
window.shareOnWhatsApp = shareOnWhatsApp;
window.openDetailModal = openDetailModal;                            
window.closeDetailModal = closeDetailModal;
window.filterListings = filterListings;
window.executeLocalFilters = executeLocalFilters;
window.renderListings = renderListings;
window.resetAllFilters = resetAllFilters;
window.updateFavBtnStyle = updateFavBtnStyle;
window.getTimeAgo = getTimeAgo;
window.closeSellerProfileModal = closeSellerProfileModal;
window.openCategoryDetailModal = openCategoryDetailModal;
window.closeCategoryDetailModal = closeCategoryDetailModal;
window.renderMap = renderMap;
window.initFormMap = initFormMap;
window.updateFormMapCenter = updateFormMapCenter;
window.updateMarqueeData = updateMarqueeData;
window.renderPaginationControls = renderPaginationControls;
window.loadFavoriteListings = loadFavoriteListings;
window.openInboxTab = openInboxTab;

/* =========================================================================================
   ORONTES — YENİ MODÜLLER (Mevcut özelliklerin hiçbiri değiştirilmemiş / silinmemiştir)
   1) ALIM TALEPLERİ  → Tersine Pazar Yeri ("Ne Arıyorsun?")
   2) HATAY İNTERAKTİF HASAT & SEZON TAKVİMİ
   ========================================================================================= */

/* ------------------------------- ORTAK SABİTLER ------------------------------- */

window.HATAY_DISTRICT_LIST = [
    'Altınözü', 'Antakya', 'Arsuz', 'Belen', 'Defne', 'Dörtyol', 'Erzin', 'Hassa',
    'İskenderun', 'Kırıkhan', 'Kumlu', 'Payas', 'Reyhanlı', 'Samandağ', 'Yayladağı'
];

window.ALL_CATEGORY_LIST = [
    "Zeytin & Yağ", "Narenciye", "Salça & Sos", "Bakliyat & Hububat", "Sebze & Sera",
    "Canlı Hayvan & Süt", "Fide & Tohum", "El Sanatları", "Giyim & Aksesuar",
    "Ev Yapımı Ürünler", "Tadilat & Tamirat", "Özel Ders", "Temizlik",
    "Tarım İşçiliği", "Nakliye & Lojistik", "Diğer"
];

window.BR_BUYER_TYPES = [
    "🏢 Toptancı / Hal Esnafı",
    "🍽️ Restoran & Otel",
    "🛒 Market / Zincir Market",
    "🚢 İhracatçı",
    "🏭 Fabrika / İşleme Tesisi",
    "🤝 Kooperatif / Birlik",
    "📦 E-Ticaret Satıcısı",
    "👤 Bireysel Alıcı"
];

/* =========================================================================================
   MODÜL 1 — ALIM TALEPLERİ (TERSİNE PAZAR YERİ)
   ========================================================================================= */

window.buyRequests = [];
window.filteredBuyRequests = [];
window.brCurrentPage = 1;
window.brItemsPerPage = 8;
window.activeBuyRequestId = null;
window.brDistrictSelection = new Set(['Tüm Hatay']);
window.brOnlyOpen = true;
window.activeBuyRequestsListener = null;
window.activeBuyRequestsQuery = null;
window.notifiedBuyRequests = new Set();

/* ---- Canlı veri dinleyicisi ---- */
window.startBuyRequestsListener = function () {
    try {
        const q = query(ref(db, 'buyRequests'), orderByChild('date'), limitToLast(120));

        if (window.activeBuyRequestsQuery && window.activeBuyRequestsListener) {
            off(window.activeBuyRequestsQuery, 'value', window.activeBuyRequestsListener);
        }

        window.activeBuyRequestsQuery = q;
        window.activeBuyRequestsListener = onValue(q, (snapshot) => {
            const items = [];
            snapshot.forEach((child) => {
                items.push({ id: child.key, ...child.val() });
            });
            items.sort((a, b) => (b.date || 0) - (a.date || 0));

            // Üreticiye "senin kategorinde alıcı var" bildirimi (tavuk-yumurta problemi çözümü)
            if (window.currentUser && window.loginSessionTime) {
                const myCategories = new Set(
                    (window.listings || []).filter(l => l.uid === window.currentUser.uid).map(l => l.category)
                );
                items.forEach(rq => {
                    if (!rq.date || rq.uid === window.currentUser.uid) return;
                    if (window.notifiedBuyRequests.has(rq.id)) return;
                    const isFresh = rq.date > window.loginSessionTime && (Date.now() - rq.date) < 20000;
                    if (isFresh && myCategories.has(rq.category)) {
                        window.notifiedBuyRequests.add(rq.id);
                        window.showToast(`🤝 Sizin kategorinizde yeni ALIM TALEBİ: "${rq.title}" — hemen teklif verin!`, "success");
                    }
                });
            }

            window.buyRequests = items;
            window.executeBuyRequestFilters();

            if (typeof window.updateMarqueeData === 'function') window.updateMarqueeData();

            const brTab = document.getElementById('tab-content-buyrequests');
            if (brTab && !brTab.classList.contains('hidden')) window.loadMyBuyRequests();
        }, (err) => {
            console.warn('Alım talepleri okunamadı:', err);
            const grid = document.getElementById('buyrequests-grid');
            if (grid) {
                grid.innerHTML = `<div class="col-span-full text-center py-10 bg-white rounded-2xl border border-gray-200 text-gray-500 text-xs">
                    <i class="fa-solid fa-triangle-exclamation text-lux-gold text-xl block mb-2"></i>
                    <b class="text-lux-dark block mb-1">Alım talepleri şu anda görüntülenemiyor.</b>
                    Lütfen birkaç saniye sonra sayfayı yenileyin.
                </div>`;
            }
        });
    } catch (err) {
        console.warn('Alım talebi dinleyicisi başlatılamadı:', err);
    }
};

/* ---- Filtreleme ---- */
window.executeBuyRequestFilters = function () {
    const searchEl = document.getElementById('br-search');
    const catEl = document.getElementById('br-category-filter');
    const distEl = document.getElementById('br-district-filter');
    const sortEl = document.getElementById('br-sort-filter');

    const search = searchEl ? searchEl.value.toLocaleLowerCase('tr-TR') : '';
    const category = catEl ? catEl.value : '';
    const district = distEl ? distEl.value : '';
    const sort = sortEl ? sortEl.value : 'newest';

    window.filteredBuyRequests = (window.buyRequests || []).filter(rq => {
        const haystack = `${rq.title || ''} ${rq.desc || ''} ${rq.category || ''} ${rq.buyerName || ''}`.toLocaleLowerCase('tr-TR');
        const matchesSearch = !search || haystack.includes(search);
        const matchesCategory = !category || rq.category === category;

        const districts = Array.isArray(rq.districts) ? rq.districts : (rq.districts ? [rq.districts] : []);
        const isAllHatay = districts.length === 0 || districts.includes('Tüm Hatay');
        const matchesDistrict = !district || isAllHatay || districts.includes(district);

        const matchesStatus = !window.brOnlyOpen || (rq.status || 'Açık') === 'Açık';
        return matchesSearch && matchesCategory && matchesDistrict && matchesStatus;
    });

    if (sort === 'oldest') window.filteredBuyRequests.sort((a, b) => (a.date || 0) - (b.date || 0));
    else if (sort === 'price-high') window.filteredBuyRequests.sort((a, b) => (Number(b.targetPrice) || 0) - (Number(a.targetPrice) || 0));
    else if (sort === 'price-low') window.filteredBuyRequests.sort((a, b) => (Number(a.targetPrice) || Infinity) - (Number(b.targetPrice) || Infinity));
    else if (sort === 'urgent') window.filteredBuyRequests.sort((a, b) => (b.isUrgent ? 1 : 0) - (a.isUrgent ? 1 : 0) || (b.date || 0) - (a.date || 0));
    else window.filteredBuyRequests.sort((a, b) => (b.date || 0) - (a.date || 0));

    window.brCurrentPage = 1;
    window.renderBuyRequests();
};

window.toggleBuyRequestOpenOnly = function () {
    window.brOnlyOpen = !window.brOnlyOpen;
    const btn = document.getElementById('br-open-toggle');
    if (btn) {
        btn.className = window.brOnlyOpen
            ? "bg-lux-gold text-lux-dark font-bold px-3 py-2 rounded-xl text-xs transition whitespace-nowrap"
            : "bg-lux-olive/40 text-lux-sage font-semibold px-3 py-2 rounded-xl text-xs transition whitespace-nowrap border border-lux-gold/20";
        btn.innerHTML = window.brOnlyOpen
            ? '<i class="fa-solid fa-toggle-on mr-1"></i> Sadece Açık Talepler'
            : '<i class="fa-solid fa-toggle-off mr-1"></i> Kapananlar Dahil';
    }
    window.executeBuyRequestFilters();
};

window.resetBuyRequestFilters = function () {
    const ids = ['br-search', 'br-category-filter', 'br-district-filter'];
    ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    const sortEl = document.getElementById('br-sort-filter');
    if (sortEl) sortEl.value = 'newest';
    window.brOnlyOpen = true;
    const btn = document.getElementById('br-open-toggle');
    if (btn) {
        btn.className = "bg-lux-gold text-lux-dark font-bold px-3 py-2 rounded-xl text-xs transition whitespace-nowrap";
        btn.innerHTML = '<i class="fa-solid fa-toggle-on mr-1"></i> Sadece Açık Talepler';
    }
    window.executeBuyRequestFilters();
};

/* ---- Yardımcılar ---- */
window.getBuyRequestDistrictText = function (rq) {
    const districts = Array.isArray(rq.districts) ? rq.districts : (rq.districts ? [rq.districts] : []);
    if (districts.length === 0 || districts.includes('Tüm Hatay')) return 'Tüm Hatay (Farketmez)';
    return districts.join(' · ');
};

window.getMatchingListingsForRequest = function (rq) {
    const districts = Array.isArray(rq.districts) ? rq.districts : (rq.districts ? [rq.districts] : []);
    const isAllHatay = districts.length === 0 || districts.includes('Tüm Hatay');
    return (window.listings || []).filter(l => {
        if (rq.category && l.category !== rq.category) return false;
        if (!isAllHatay && !districts.includes(l.district)) return false;
        return true;
    }).sort((a, b) => (b.date || 0) - (a.date || 0));
};

/* ---- Kart listesi ---- */
window.renderBuyRequests = function () {
    const grid = document.getElementById('buyrequests-grid');
    if (!grid) return;

    const items = window.filteredBuyRequests || [];
    const countEl = document.getElementById('br-total-count');
    const openCount = (window.buyRequests || []).filter(r => (r.status || 'Açık') === 'Açık').length;
    if (countEl) countEl.innerText = `${items.length} talep listelendi · ${openCount} açık alım talebi`;

    grid.innerHTML = '';

    if (items.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-center py-12 bg-white rounded-2xl border border-dashed border-lux-olive/40 text-gray-500 text-xs">
            <i class="fa-solid fa-cart-flatbed text-2xl text-lux-sage block mb-2"></i>
            <b class="text-lux-dark block mb-1">Bu kriterlerde alım talebi bulunamadı.</b>
            Toptancı, restoran, otel veya hal esnafıysanız aradığınız ürünü buraya yazın; üreticiler size teklif getirsin.
            <button onclick="window.openBuyRequestForm()" class="block mx-auto mt-3 bg-lux-dark text-white font-bold px-4 py-2 rounded-xl text-xs hover:bg-lux-olive transition">
                <i class="fa-solid fa-plus mr-1"></i> Alım Talebi Oluştur
            </button>
        </div>`;
        const pag = document.getElementById('br-pagination');
        if (pag) pag.innerHTML = '';
        return;
    }

    const startIndex = (window.brCurrentPage - 1) * window.brItemsPerPage;
    const pageItems = items.slice(startIndex, startIndex + window.brItemsPerPage);

    pageItems.forEach(rq => {
        const isClosed = (rq.status || 'Açık') !== 'Açık';
        const emoji = categoryEmojis[rq.category] || '📦';
        const matchCount = window.getMatchingListingsForRequest(rq).length;

        const card = document.createElement('div');
        card.className = `bg-white rounded-2xl border ${isClosed ? 'border-gray-200 opacity-70' : (rq.isUrgent ? 'border-[1.5px] border-red-500' : 'border-lux-olive/30')} p-4 flex flex-col justify-between hover:shadow-lg transition-all duration-300`;
        card.innerHTML = `
            <div>
                <div class="flex items-start justify-between gap-2 mb-2">
                    <span class="bg-lux-dark text-lux-gold text-[9px] font-extrabold px-2 py-1 rounded-md uppercase tracking-wide whitespace-nowrap">
                        <i class="fa-solid fa-cart-shopping mr-0.5"></i> Alım Talebi
                    </span>
                    <span class="text-[9px] text-gray-400 whitespace-nowrap"><i class="fa-regular fa-clock mr-0.5"></i>${getTimeAgo(rq.date)}</span>
                </div>

                <div class="flex flex-wrap gap-1 mb-2">
                    ${isClosed ? '<span class="bg-gray-500 text-white font-bold text-[9px] px-2 py-0.5 rounded">KAPANDI</span>' : ''}
                    ${rq.isUrgent ? '<span class="bg-red-600 text-white font-bold text-[9px] px-2 py-0.5 rounded animate-pulse">🔥 ACİL</span>' : ''}
                    ${rq.recurring ? `<span class="bg-lux-olive text-white font-bold text-[9px] px-2 py-0.5 rounded">🔁 DÜZENLİ ALIM${rq.frequency ? ' · ' + escapeHtml(rq.frequency) : ''}</span>` : ''}
                    ${rq.buyerType ? `<span class="bg-lux-bg text-lux-dark font-semibold text-[9px] px-2 py-0.5 rounded border border-gray-200">${escapeHtml(rq.buyerType)}</span>` : ''}
                </div>

                <h3 onclick="window.openBuyRequestDetail('${escapeHtml(rq.id)}')" class="font-bold text-lux-dark text-xs hover:text-lux-olive cursor-pointer line-clamp-2 mb-1.5">
                    ${emoji} ${escapeHtml(rq.title || 'Alım talebi')}
                </h3>

                <div class="text-[10px] text-gray-500 space-y-1">
                    <p><i class="fa-solid fa-weight-hanging text-lux-gold w-3"></i> Aranan miktar: <b class="text-lux-dark">${escapeHtml(rq.quantity || 'Belirtilmedi')} ${escapeHtml(rq.unit || '')}</b></p>
                    <p><i class="fa-solid fa-location-dot text-lux-gold w-3"></i> ${escapeHtml(window.getBuyRequestDistrictText(rq))}</p>
                    ${rq.deadline ? `<p><i class="fa-solid fa-calendar-day text-lux-gold w-3"></i> Teslim / Termin: ${escapeHtml(rq.deadline)}</p>` : ''}
                    ${matchCount > 0 ? `<p class="text-emerald-700 font-semibold"><i class="fa-solid fa-seedling w-3"></i> Vitrinde ${matchCount} uygun ilan var</p>` : ''}
                </div>
            </div>

            <div class="border-t border-gray-100 mt-3 pt-2.5 flex items-end justify-between gap-2">
                <div>
                    <span class="text-[9px] text-gray-400 block">${rq.targetPrice ? 'Hedef / Bütçe' : 'Fiyat'}</span>
                    <span class="text-base font-bold text-lux-dark">${rq.targetPrice ? `${escapeHtml(String(rq.targetPrice))} TL` : 'Teklif Bekliyor'}</span>
                    <span class="text-[9px] text-gray-400 block">${escapeHtml(rq.buyerName || 'Alıcı')}</span>
                </div>
                <button onclick="window.openBuyRequestDetail('${escapeHtml(rq.id)}')" class="text-[11px] ${isClosed ? 'bg-lux-bg text-gray-500' : 'bg-lux-gold text-lux-dark hover:bg-[#ad9868]'} font-bold px-2.5 py-1.5 rounded-lg transition whitespace-nowrap">
                    ${isClosed ? 'Detay' : 'Teklif Ver'}
                </button>
            </div>
        `;
        window.makeCardClickable(card, () => window.openBuyRequestDetail(rq.id));
        grid.appendChild(card);
    });

    window.renderBuyRequestPagination(items.length);
};

window.renderBuyRequestPagination = function (totalItems) {
    const container = document.getElementById('br-pagination');
    if (!container) return;
    const totalPages = Math.ceil(totalItems / window.brItemsPerPage);
    if (totalPages <= 1) { container.innerHTML = ''; return; }

    let html = `<button onclick="window.changeBuyRequestPage(${window.brCurrentPage - 1})" ${window.brCurrentPage === 1 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border bg-white text-xs disabled:opacity-40"><i class="fa-solid fa-chevron-left"></i></button>`;
    for (let i = 1; i <= totalPages; i++) {
        html += `<button onclick="window.changeBuyRequestPage(${i})" class="px-3 py-1 rounded-lg text-xs font-bold ${i === window.brCurrentPage ? 'bg-lux-dark text-white' : 'bg-white border text-gray-700'}">${i}</button>`;
    }
    html += `<button onclick="window.changeBuyRequestPage(${window.brCurrentPage + 1})" ${window.brCurrentPage === totalPages ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border bg-white text-xs disabled:opacity-40"><i class="fa-solid fa-chevron-right"></i></button>`;
    container.innerHTML = html;
};

window.changeBuyRequestPage = function (page) {
    const totalPages = Math.max(1, Math.ceil((window.filteredBuyRequests || []).length / window.brItemsPerPage));
    window.brCurrentPage = Math.min(Math.max(1, page), totalPages);
    window.renderBuyRequests();
    window.goToSection('buyrequests-section');
};

/* ---- İlçe seçim çipleri (form) ---- */
window.renderBrDistrictChips = function () {
    const box = document.getElementById('br-district-chips');
    if (!box) return;
    box.innerHTML = '';

    const makeChip = (label) => {
        const chip = document.createElement('span');
        const isSelected = window.brDistrictSelection.has(label);
        chip.innerText = label;
        chip.className = `cursor-pointer text-[10px] px-2 py-1 rounded-full border transition-all ${isSelected ? 'bg-lux-dark text-lux-gold border-lux-gold font-bold' : 'bg-white hover:bg-lux-bg text-lux-dark border-gray-300 font-medium'}`;
        chip.onclick = () => {
            if (label === 'Tüm Hatay') {
                window.brDistrictSelection.clear();
                window.brDistrictSelection.add('Tüm Hatay');
            } else {
                window.brDistrictSelection.delete('Tüm Hatay');
                if (window.brDistrictSelection.has(label)) window.brDistrictSelection.delete(label);
                else window.brDistrictSelection.add(label);
                if (window.brDistrictSelection.size === 0) window.brDistrictSelection.add('Tüm Hatay');
            }
            window.renderBrDistrictChips();
        };
        box.appendChild(chip);
    };

    makeChip('Tüm Hatay');
    window.HATAY_DISTRICT_LIST.forEach(d => makeChip(d));
};

/* ---- Form modalı ---- */
window.openBuyRequestForm = function (prefill) {
    if (!window.currentUser) {
        window.showToast("Alım talebi oluşturmak için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }

    const form = document.getElementById('buyrequest-form');
    if (form) form.reset();

    document.getElementById('br-edit-id').value = '';
    document.getElementById('br-form-title-text').innerText = 'Alım Talebi Oluştur (Ne Arıyorsun?)';
    document.getElementById('br-submit-btn').innerText = 'Talebi Yayınla';

    window.brDistrictSelection = new Set(['Tüm Hatay']);
    window.renderBrDistrictChips();
    if (typeof window.toggleBrFrequency === 'function') window.toggleBrFrequency();

    const nameEl = document.getElementById('br-name');
    const phoneEl = document.getElementById('br-phone');
    if (nameEl) nameEl.value = window.userExtraData.username || window.currentUser.displayName || (window.currentUser.email || '').split('@')[0];
    if (phoneEl) phoneEl.value = window.userExtraData.phone || '';

    if (prefill && prefill.category) {
        const catEl = document.getElementById('br-category');
        if (catEl) catEl.value = prefill.category;
    }
    if (prefill && prefill.title) {
        const tEl = document.getElementById('br-title');
        if (tEl) tEl.value = prefill.title;
    }
    if (prefill && prefill.districts && prefill.districts.length) {
        window.brDistrictSelection = new Set(prefill.districts);
        window.renderBrDistrictChips();
    }

    document.getElementById('buyrequest-detail-modal').classList.add('hidden');
    document.getElementById('buyrequest-form-modal').classList.remove('hidden');
};

window.closeBuyRequestForm = function () {
    document.getElementById('buyrequest-form-modal').classList.add('hidden');
};

window.openBuyRequestFormForEdit = function (id) {
    const rq = (window.buyRequests || []).find(r => r.id === id);
    if (!rq) return;
    if (!window.currentUser || rq.uid !== window.currentUser.uid) {
        window.showToast("Bu talebi düzenleme yetkiniz yok.", "error");
        return;
    }

    document.getElementById('br-edit-id').value = rq.id;
    document.getElementById('br-form-title-text').innerText = 'Alım Talebini Düzenle';
    document.getElementById('br-submit-btn').innerText = 'Değişiklikleri Kaydet';

    document.getElementById('br-buyer-type').value = rq.buyerType || window.BR_BUYER_TYPES[0];
    document.getElementById('br-category').value = rq.category || '';
    document.getElementById('br-title').value = rq.title || '';
    document.getElementById('br-quantity').value = rq.quantity || '';
    document.getElementById('br-unit').value = rq.unit || '';
    document.getElementById('br-target-price').value = rq.targetPrice || '';
    document.getElementById('br-deadline').value = rq.deadline || '';
    document.getElementById('br-desc').value = rq.desc || '';
    document.getElementById('br-name').value = rq.buyerName || '';
    document.getElementById('br-phone').value = rq.phone || '';
    document.getElementById('br-recurring').checked = !!rq.recurring;
    if (document.getElementById('br-frequency') && rq.frequency) document.getElementById('br-frequency').value = rq.frequency;
    if (typeof window.toggleBrFrequency === 'function') window.toggleBrFrequency();
    document.getElementById('br-urgent').checked = !!rq.isUrgent;

    const districts = Array.isArray(rq.districts) ? rq.districts : (rq.districts ? [rq.districts] : ['Tüm Hatay']);
    window.brDistrictSelection = new Set(districts.length ? districts : ['Tüm Hatay']);
    window.renderBrDistrictChips();

    document.getElementById('buyrequest-detail-modal').classList.add('hidden');
    document.getElementById('buyrequest-form-modal').classList.remove('hidden');
};

window.handleBuyRequestSubmit = async function (e) {
    e.preventDefault();
    if (!window.currentUser) {
        window.showToast("Alım talebi için giriş yapmalısınız.", "warning");
        return;
    }

    const btn = document.getElementById('br-submit-btn');
    const editId = document.getElementById('br-edit-id').value;

    const title = document.getElementById('br-title').value.trim();
    const category = document.getElementById('br-category').value;
    const quantity = document.getElementById('br-quantity').value.trim();
    const phone = document.getElementById('br-phone').value.trim();
    const buyerName = document.getElementById('br-name').value.trim();

    if (!title || !category || !quantity || !buyerName || !phone) {
        window.showToast("Lütfen zorunlu (*) alanları doldurun.", "warning");
        return;
    }

    const cleanPhone = phone.replace(/[^0-9]/g, '');
    if (cleanPhone.length < 10) {
        window.showToast("Lütfen geçerli bir WhatsApp numarası girin.", "warning");
        return;
    }

    const districts = Array.from(window.brDistrictSelection);
    const existing = editId ? (window.buyRequests || []).find(r => r.id === editId) : null;

    if (editId && (!existing || existing.uid !== window.currentUser.uid)) {
        window.showToast("Bu talebi düzenleme yetkiniz yok.", "error");
        return;
    }

    const originalText = btn.innerText;
    btn.disabled = true;
    btn.innerText = "Kaydediliyor...";

    const payload = {
        uid: window.currentUser.uid,
        buyerName: buyerName,
        phone: phone,
        buyerType: document.getElementById('br-buyer-type').value,
        title: title,
        category: category,
        quantity: quantity,
        unit: document.getElementById('br-unit').value.trim() || 'KG',
        targetPrice: Number(document.getElementById('br-target-price').value) || null,
        deadline: document.getElementById('br-deadline').value.trim() || null,
        districts: districts.length ? districts : ['Tüm Hatay'],
        recurring: document.getElementById('br-recurring').checked,
        frequency: (document.getElementById('br-recurring').checked && document.getElementById('br-frequency'))
            ? document.getElementById('br-frequency').value : null,
        isUrgent: document.getElementById('br-urgent').checked,
        desc: document.getElementById('br-desc').value.trim() || null,
        status: existing ? (existing.status || 'Açık') : 'Açık',
        date: existing ? existing.date : Date.now(),
        updatedAt: Date.now()
    };

    try {
        if (editId) {
            await update(ref(db, 'buyRequests/' + editId), payload);
            window.showToast("Alım talebiniz güncellendi.", "success");
        } else {
            await push(ref(db, 'buyRequests'), payload);
            window.showToast("🤝 Alım talebiniz yayınlandı! Üreticiler size teklif gönderebilir.", "success");
        }
        window.closeBuyRequestForm();
        window.goToSection('buyrequests-section');
    } catch (err) {
        console.error(err);
        window.showToast("Talep kaydedilemedi: " + (err && err.message ? err.message : 'Bilinmeyen hata'), "error");
    } finally {
        btn.disabled = false;
        btn.innerText = originalText;
    }
};

/* ---- Detay modalı ---- */
window.openBuyRequestDetail = function (id) {
    const rq = (window.buyRequests || []).find(r => r.id === id);
    if (!rq) return;

    window.activeBuyRequestId = id;
    const isClosed = (rq.status || 'Açık') !== 'Açık';
    const isOwner = window.currentUser && rq.uid === window.currentUser.uid;
    const emoji = categoryEmojis[rq.category] || '📦';

    document.getElementById('brd-title').innerText = `${emoji} ${rq.title || 'Alım Talebi'}`;
    document.getElementById('brd-category').innerText = rq.category || '-';
    document.getElementById('brd-time').innerText = getTimeAgo(rq.date);
    document.getElementById('brd-quantity').innerText = `${rq.quantity || 'Belirtilmedi'} ${rq.unit || ''}`;
    document.getElementById('brd-target-price').innerText = rq.targetPrice ? `${rq.targetPrice} TL` : 'Belirtilmedi (Teklif bekleniyor)';
    document.getElementById('brd-deadline').innerText = rq.deadline || 'Belirtilmedi';
    document.getElementById('brd-districts').innerText = window.getBuyRequestDistrictText(rq);
    document.getElementById('brd-desc').innerText = rq.desc || 'Ek açıklama girilmedi.';
    document.getElementById('brd-buyer').innerText = rq.buyerName || 'Alıcı';
    document.getElementById('brd-buyer-type').innerText = rq.buyerType || '-';

    const badges = document.getElementById('brd-badges');
    badges.innerHTML = `
        ${isClosed ? '<span class="bg-gray-500 text-white font-bold text-[9px] px-2 py-0.5 rounded">KAPANDI</span>' : '<span class="bg-emerald-600 text-white font-bold text-[9px] px-2 py-0.5 rounded">AÇIK TALEP</span>'}
        ${rq.isUrgent ? '<span class="bg-red-600 text-white font-bold text-[9px] px-2 py-0.5 rounded">🔥 ACİL</span>' : ''}
        ${rq.recurring ? `<span class="bg-lux-olive text-white font-bold text-[9px] px-2 py-0.5 rounded">🔁 DÜZENLİ ALIM${rq.frequency ? ' · ' + escapeHtml(rq.frequency) : ''}</span>` : ''}
    `;

    // WhatsApp köprüsü
    const waBtn = document.getElementById('brd-whatsapp');
    let cleanPhone = rq.phone ? rq.phone.replace(/[^0-9]/g, '') : '';
    if (cleanPhone.startsWith('0')) cleanPhone = cleanPhone.substring(1);
    if (waBtn) {
        if (cleanPhone) {
            const waMsg = `Merhaba ${rq.buyerName || ''}, ORONTES üzerindeki "${rq.title}" alım talebiniz için ürünüm/teklifim var. Görüşmek isterim.`;
            waBtn.href = `https://wa.me/90${cleanPhone}?text=${encodeURIComponent(waMsg)}`;
            waBtn.dataset.contactKind = 'alimTalebi';
            waBtn.dataset.contactId = rq.id;
            waBtn.dataset.contactCategory = rq.category || '';
            waBtn.classList.remove('hidden');
        } else {
            waBtn.classList.add('hidden');
        }
    }

    // Sahibi kontrolleri
    const ownerBox = document.getElementById('brd-owner-actions');
    const offerBox = document.getElementById('brd-offer-box');
    if (isOwner) {
        ownerBox.classList.remove('hidden');
        offerBox.classList.add('hidden');
        document.getElementById('brd-status-btn').innerHTML = isClosed
            ? '<i class="fa-solid fa-lock-open mr-1"></i> Talebi Yeniden Aç'
            : '<i class="fa-solid fa-lock mr-1"></i> Talebi Kapat';
    } else {
        ownerBox.classList.add('hidden');
        offerBox.classList.toggle('hidden', isClosed);
    }

    const closedNote = document.getElementById('brd-closed-note');
    if (closedNote) closedNote.classList.toggle('hidden', !isClosed);

    // Vitrindeki uygun ilanlar
    const matchBox = document.getElementById('brd-matches');
    const matches = window.getMatchingListingsForRequest(rq).slice(0, 6);
    if (matchBox) {
        if (matches.length === 0) {
            matchBox.innerHTML = `<p class="text-[11px] text-gray-400 italic">Bu kritere uygun vitrin ilanı şu an görünmüyor. Talebiniz yayında kaldıkça üreticiler size ulaşabilir.</p>`;
        } else {
            matchBox.innerHTML = '';
            matches.forEach(item => {
                const row = document.createElement('div');
                row.className = "flex justify-between items-center bg-lux-bg/40 p-2 rounded-xl border border-gray-200/60 text-xs cursor-pointer hover:bg-lux-sage/20 transition";
                row.onclick = () => { window.closeBuyRequestDetail(); window.openDetailModal(item.id); };
                row.innerHTML = `
                    <div class="flex items-center gap-2 min-w-0">
                        <img src="${escapeHtml(window.listingThumb(item))}" loading="lazy" class="w-9 h-9 rounded-lg object-cover shrink-0">
                        <div class="min-w-0">
                            <span class="font-bold text-lux-dark block line-clamp-1">${escapeHtml(item.title)}</span>
                            <span class="text-[10px] text-gray-500">${item.price} TL · ${escapeHtml(window.getListingPlaceText(item))}</span>
                        </div>
                    </div>
                    <i class="fa-solid fa-chevron-right text-gray-400 text-[10px]"></i>
                `;
                matchBox.appendChild(row);
            });
        }
    }

    const priceInput = document.getElementById('brd-offer-price');
    const noteInput = document.getElementById('brd-offer-note');
    if (priceInput) priceInput.value = '';
    if (noteInput) noteInput.value = '';

    document.getElementById('buyrequest-detail-modal').classList.remove('hidden');
};

window.closeBuyRequestDetail = function () {
    document.getElementById('buyrequest-detail-modal').classList.add('hidden');
    window.activeBuyRequestId = null;
};

/* ---- Üreticiden alıcıya tedarik teklifi (mevcut 'offers' altyapısını kullanır) ---- */
window.submitSupplyOffer = async function () {
    if (!window.currentUser) {
        window.showToast("Teklif göndermek için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }
    const rq = (window.buyRequests || []).find(r => r.id === window.activeBuyRequestId);
    if (!rq) return;

    if (rq.uid === window.currentUser.uid) {
        window.showToast("Kendi alım talebinize teklif gönderemezsiniz.", "error");
        return;
    }
    if ((rq.status || 'Açık') !== 'Açık') {
        window.showToast("Bu alım talebi kapatılmış.", "warning");
        return;
    }

    const price = document.getElementById('brd-offer-price').value;
    const note = document.getElementById('brd-offer-note').value;

    if (!price) {
        window.showToast("Lütfen ürün/hizmet için birim fiyatınızı girin.", "warning");
        return;
    }

    const btn = document.getElementById('brd-offer-btn');
    if (btn) { btn.disabled = true; btn.innerText = "Gönderiliyor..."; }

    try {
        await push(ref(db, 'offers'), {
            offerKind: 'supply',
            requestId: rq.id,
            listingId: rq.id,
            listingTitle: rq.title,
            sellerUid: rq.uid,
            buyerUid: window.currentUser.uid,
            buyerName: window.userExtraData.username || window.currentUser.displayName || window.currentUser.email,
            buyerPhone: window.userExtraData.phone || 'Belirtilmedi',
            offeredPrice: price,
            note: note,
            status: 'Beklemede',
            date: Date.now()
        });
        window.showToast("Tedarik teklifiniz alıcıya iletildi! Yanıtı 'Gelen / Gönderilen' sekmesinden takip edebilirsiniz.", "success");
        document.getElementById('brd-offer-price').value = '';
        document.getElementById('brd-offer-note').value = '';
    } catch (err) {
        window.showToast("Teklif iletilemedi: " + (err && err.message ? err.message : 'Bilinmeyen hata'), "error");
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = "Tedarik Teklifimi Gönder"; }
    }
};

window.toggleBuyRequestStatus = async function () {
    const rq = (window.buyRequests || []).find(r => r.id === window.activeBuyRequestId);
    if (!rq || !window.currentUser || rq.uid !== window.currentUser.uid) return;
    const newStatus = (rq.status || 'Açık') === 'Açık' ? 'Kapandı' : 'Açık';
    try {
        await update(ref(db, 'buyRequests/' + rq.id), { status: newStatus, updatedAt: Date.now() });
        window.showToast(`Talep durumu "${newStatus}" olarak güncellendi.`, "success");
        setTimeout(() => window.openBuyRequestDetail(rq.id), 300);
    } catch (err) {
        window.showToast("Durum güncellenemedi: " + err.message, "error");
    }
};

window.deleteBuyRequest = async function (id) {
    const targetId = id || window.activeBuyRequestId;
    const rq = (window.buyRequests || []).find(r => r.id === targetId);
    if (!rq || !window.currentUser || rq.uid !== window.currentUser.uid) {
        window.showToast("Bu talebi silme yetkiniz yok.", "error");
        return;
    }
    if (!confirm("Bu alım talebini silmek istediğinizden emin misiniz?")) return;
    try {
        await remove(ref(db, 'buyRequests/' + targetId));
        window.showToast("Alım talebi silindi.", "success");
        window.closeBuyRequestDetail();
        if (typeof window.loadMyBuyRequests === 'function') window.loadMyBuyRequests();
    } catch (err) {
        window.showToast("Silinemedi: " + err.message, "error");
    }
};

/* ---- Hesabım > Alım Taleplerim sekmesi ---- */
window.loadMyBuyRequests = function () {
    const container = document.getElementById('tab-content-buyrequests');
    if (!container) return;
    if (!window.currentUser) { container.innerHTML = ''; return; }

    const mine = (window.buyRequests || []).filter(r => r.uid === window.currentUser.uid);
    container.innerHTML = `
        <button onclick="closeAccountModal(); window.openBuyRequestForm();" class="w-full bg-lux-dark text-white font-bold py-2 rounded-xl text-xs hover:bg-lux-olive transition mb-2">
            <i class="fa-solid fa-plus mr-1"></i> Yeni Alım Talebi Oluştur
        </button>
    `;

    if (mine.length === 0) {
        container.innerHTML += `<p class="text-xs text-gray-400 italic">Henüz bir alım talebiniz yok. Aradığınız ürünü yazın, üreticiler size teklif getirsin.</p>`;
        return;
    }

    mine.forEach(rq => {
        const isClosed = (rq.status || 'Açık') !== 'Açık';
        const row = document.createElement('div');
        row.className = "flex justify-between items-center bg-lux-bg/40 p-2.5 rounded-xl border border-gray-200/60 text-xs";
        row.innerHTML = `
            <div class="min-w-0 pr-2">
                <span class="font-bold text-lux-dark block line-clamp-1">${categoryEmojis[rq.category] || '📦'} ${escapeHtml(rq.title)}</span>
                <span class="text-[10px] text-gray-500">${escapeHtml(rq.quantity || '')} ${escapeHtml(rq.unit || '')} · ${escapeHtml(window.getBuyRequestDistrictText(rq))}</span>
                <span class="text-[9px] font-bold ${isClosed ? 'text-gray-500' : 'text-emerald-700'} block">${isClosed ? 'KAPANDI' : 'AÇIK'}</span>
            </div>
            <div class="flex space-x-1 shrink-0">
                <button onclick="closeAccountModal(); window.openBuyRequestDetail('${escapeHtml(rq.id)}')" class="bg-lux-dark text-white text-[10px] px-2 py-1 rounded">İncele</button>
                <button onclick="closeAccountModal(); window.openBuyRequestFormForEdit('${escapeHtml(rq.id)}')" class="bg-amber-100 text-amber-800 text-[10px] px-2 py-1 rounded"><i class="fa-solid fa-pen"></i></button>
                <button onclick="window.deleteBuyRequest('${escapeHtml(rq.id)}')" class="bg-red-100 text-red-600 text-[10px] px-2 py-1 rounded"><i class="fa-solid fa-trash-can"></i></button>
            </div>
        `;
        container.appendChild(row);
    });
};

/* ---- Gelen kutusundaki teklif kartından hedefe gitme (ilan veya alım talebi) ---- */
window.openOfferTargetModal = function (kind, targetId) {
    if (kind === 'supply') {
        const rq = (window.buyRequests || []).find(r => r.id === targetId);
        if (rq) { window.openBuyRequestDetail(targetId); return; }
        window.showToast("Bu alım talebi kaldırılmış veya artık listede değil.", "warning");
        return;
    }
    window.openDetailModal(targetId);
};

/* =========================================================================================
   MODÜL 2 — HATAY İNTERAKTİF HASAT & SEZON TAKVİMİ
   ========================================================================================= */

window.TR_MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
window.TR_MONTHS_SHORT = ['Oc', 'Şu', 'Mr', 'Ni', 'My', 'Hz', 'Tm', 'Ağ', 'Ey', 'Ek', 'Ka', 'Ar'];

/* months: hasat ayları (1-12) · peak: rekoltenin en yoğun olduğu aylar */
window.HATAY_HARVEST_DATA = [
    {
        name: 'Sofralık & Yağlık Zeytin', emoji: '🫒', category: 'Zeytin & Yağ', keyword: 'zeytin',
        districts: ['Altınözü', 'Yayladağı', 'Antakya', 'Kırıkhan', 'Belen', 'Reyhanlı', 'Hassa'],
        months: [9, 10, 11, 12], peak: [10, 11],
        note: 'Halhalı ve Sarı Haşebi çeşitleri öne çıkar. Ekim–Kasım rekolte zirvesidir; ön bağlantı Eylül başında yapılır.'
    },
    {
        name: 'Soğuk Sıkım Zeytinyağı', emoji: '🫗', category: 'Zeytin & Yağ', keyword: 'zeytinyağı',
        districts: ['Altınözü', 'Yayladağı', 'Antakya', 'Belen', 'Kırıkhan'],
        months: [11, 12, 1], peak: [11, 12],
        note: 'Sıkım sezonu hasadın hemen ardından açılır. Yeni sezon (erken hasat) yağ için Kasım ayı takip edilmelidir.'
    },
    {
        name: 'Mandalina (Nova / Satsuma)', emoji: '🍊', category: 'Narenciye', keyword: 'mandalina',
        districts: ['Dörtyol', 'Erzin', 'Payas', 'Samandağ', 'Arsuz', 'İskenderun'],
        months: [10, 11, 12], peak: [11],
        note: 'Erkenci çeşitler Ekim ortasında piyasaya çıkar. Zincir market tedarikçileri Eylül’de ön bağlantı yapar.'
    },
    {
        name: 'W. Murcott Mandalina', emoji: '🍊', category: 'Narenciye', keyword: 'murcott',
        districts: ['Dörtyol', 'Erzin', 'Payas', 'Arsuz'],
        months: [1, 2, 3], peak: [2],
        note: 'İhracatın lokomotifi geç çeşit. Şubat en yoğun dönem; soğuk hava deposu ile Mart sonuna kadar sürebilir.'
    },
    {
        name: 'Portakal (Washington / Valencia)', emoji: '🍊', category: 'Narenciye', keyword: 'portakal',
        districts: ['Dörtyol', 'Erzin', 'Samandağ', 'Arsuz', 'Payas'],
        months: [12, 1, 2, 3, 4], peak: [1, 2],
        note: 'Washington kışın, Valencia ilkbaharda toplanır. Meyve suyu fabrikaları için sıkımlık tonaj bu dönemde bulunur.'
    },
    {
        name: 'Limon (Enterdonat / Mayer)', emoji: '🍋', category: 'Narenciye', keyword: 'limon',
        districts: ['Dörtyol', 'Erzin', 'Samandağ', 'Arsuz'],
        months: [9, 10, 11, 12], peak: [10, 11],
        note: 'Enterdonat Eylül sonunda başlar. Depolanabilir olduğu için yıl boyu bağlantı yapılabilir.'
    },
    {
        name: 'Greyfurt', emoji: '🍊', category: 'Narenciye', keyword: 'greyfurt',
        districts: ['Dörtyol', 'Erzin', 'Arsuz'],
        months: [11, 12, 1, 2], peak: [12],
        note: 'Star Ruby çeşidi ihracatta öne çıkar; Aralık ayı en verimli dönemdir.'
    },
    {
        name: 'Salçalık Kırmızı Biber', emoji: '🌶️', category: 'Salça & Sos', keyword: 'biber',
        districts: ['Samandağ', 'Antakya', 'Defne', 'Kumlu', 'Altınözü'],
        months: [8, 9, 10], peak: [9],
        note: 'Hatay usulü salça ve pul biber üretiminin ana dönemi. Eylül ayında toplu alım fiyatları en uygun seviyededir.'
    },
    {
        name: 'Sivri / Çarliston Biber (Sera)', emoji: '🫑', category: 'Sebze & Sera', keyword: 'biber',
        districts: ['Samandağ', 'Arsuz', 'Defne', 'Erzin'],
        months: [3, 4, 5, 6, 10, 11, 12], peak: [4, 11],
        note: 'Örtüaltı üretim sayesinde yılın büyük kısmında tedarik edilebilir; kış aylarında fiyat yükselir.'
    },
    {
        name: 'Domates (Sera)', emoji: '🍅', category: 'Sebze & Sera', keyword: 'domates',
        districts: ['Samandağ', 'Arsuz', 'Erzin', 'Dörtyol'],
        months: [3, 4, 5, 6, 10, 11, 12], peak: [5, 11],
        note: 'İki dönemli sera üretimi vardır. Hal ve market tedariki için Mayıs ve Kasım en bol dönemlerdir.'
    },
    {
        name: 'Patlıcan & Kabak (Sera)', emoji: '🍆', category: 'Sebze & Sera', keyword: 'patlıcan',
        districts: ['Samandağ', 'Arsuz', 'Defne', 'Antakya'],
        months: [4, 5, 6, 10, 11], peak: [5],
        note: 'Restoran ve otel tedarikinde düzenli haftalık alım için uygundur.'
    },
    {
        name: 'Sofralık Üzüm', emoji: '🍇', category: 'Sebze & Sera', keyword: 'üzüm',
        districts: ['Hassa', 'Kırıkhan', 'Belen', 'Yayladağı'],
        months: [7, 8, 9], peak: [8],
        note: 'Hassa üzümü bölgenin tescilli lezzetidir. Ağustos ayı hem sofralık hem pekmezlik için zirve dönemdir.'
    },
    {
        name: 'Nar', emoji: '🍎', category: 'Sebze & Sera', keyword: 'nar',
        districts: ['Erzin', 'Dörtyol', 'Hassa', 'Kırıkhan'],
        months: [9, 10, 11], peak: [10],
        note: 'Hicaznar çeşidi öne çıkar. Nar ekşisi üreticileri için Ekim ayı toplu alım dönemidir.'
    },
    {
        name: 'İncir', emoji: '🌿', category: 'Sebze & Sera', keyword: 'incir',
        districts: ['Samandağ', 'Yayladağı', 'Altınözü', 'Belen'],
        months: [7, 8, 9], peak: [8],
        note: 'Taze incir çabuk bozulduğu için kısa mesafeli ve hızlı lojistik gerektirir.'
    },
    {
        name: 'Muz (Örtüaltı)', emoji: '🍌', category: 'Sebze & Sera', keyword: 'muz',
        districts: ['Samandağ', 'Arsuz', 'Erzin', 'Dörtyol'],
        months: [9, 10, 11, 12, 1], peak: [11, 12],
        note: 'Örtüaltı üretim yıl boyu sürer; kesim yoğunluğu sonbahar–kış aylarındadır.'
    },
    {
        name: 'Avokado', emoji: '🥑', category: 'Sebze & Sera', keyword: 'avokado',
        districts: ['Samandağ', 'Arsuz', 'Dörtyol', 'Erzin'],
        months: [10, 11, 12, 1], peak: [11, 12],
        note: 'Hass çeşidi hızla yaygınlaşıyor. E-ticaret satıcıları için yüksek katma değerli üründür.'
    },
    {
        name: 'Karpuz & Kavun', emoji: '🍉', category: 'Sebze & Sera', keyword: 'karpuz',
        districts: ['Erzin', 'Dörtyol', 'Payas', 'Kumlu'],
        months: [6, 7, 8], peak: [7],
        note: 'Erzin karpuzu tır bazlı toptan alımda yaz aylarının ana ürünüdür.'
    },
    {
        name: 'Buğday & Arpa', emoji: '🌾', category: 'Bakliyat & Hububat', keyword: 'buğday',
        districts: ['Reyhanlı', 'Kırıkhan', 'Kumlu', 'Hassa', 'Antakya'],
        months: [6, 7], peak: [6],
        note: 'Amik Ovası hasadı Haziran’da başlar. Un ve yem fabrikaları için ton bazlı alım dönemi.'
    },
    {
        name: 'Dane Mısır (2. Ürün)', emoji: '🌽', category: 'Bakliyat & Hububat', keyword: 'mısır',
        districts: ['Reyhanlı', 'Kumlu', 'Kırıkhan', 'Antakya'],
        months: [9, 10], peak: [9],
        note: 'Buğday sonrası ikinci ürün olarak ekilir; yem sanayii için sonbaharda tedarik edilir.'
    },
    {
        name: 'Pamuk (Kütlü)', emoji: '🧵', category: 'Bakliyat & Hububat', keyword: 'pamuk',
        districts: ['Reyhanlı', 'Kırıkhan', 'Kumlu'],
        months: [9, 10], peak: [9],
        note: 'Amik Ovası kütlü pamuğu çırçır tesisleri için Eylül–Ekim döneminde toplanır.'
    },
    {
        name: 'Kuru Soğan & Sarımsak', emoji: '🧅', category: 'Bakliyat & Hububat', keyword: 'soğan',
        districts: ['Kumlu', 'Reyhanlı', 'Antakya', 'Kırıkhan'],
        months: [6, 7, 8], peak: [7],
        note: 'Depolanabilir ürün; yaz hasadı sonrası kış boyunca toptan tedarik edilebilir.'
    },
    {
        name: 'Defne Yaprağı', emoji: '🌿', category: 'Ev Yapımı Ürünler', keyword: 'defne',
        districts: ['Belen', 'Yayladağı', 'Antakya', 'Samandağ', 'Altınözü'],
        months: [6, 7, 8, 9], peak: [7, 8],
        note: 'Türkiye ihracatının önemli bölümü bu bölgeden çıkar; ihracatçılar için kritik sezon.'
    },
    {
        name: 'Kekik, Adaçayı & Kuru Bitki', emoji: '🌱', category: 'Ev Yapımı Ürünler', keyword: 'kekik',
        districts: ['Yayladağı', 'Altınözü', 'Belen', 'Hassa'],
        months: [5, 6, 7], peak: [6],
        note: 'Çiçeklenme döneminde toplanır. Aktar ve baharat firmaları için ideal alım dönemi.'
    },
    {
        name: 'Süzme Bal & Arı Ürünleri', emoji: '🍯', category: 'Ev Yapımı Ürünler', keyword: 'bal',
        districts: ['Belen', 'Yayladağı', 'Hassa', 'Altınözü', 'Kırıkhan'],
        months: [5, 6, 7, 8, 9], peak: [6, 7],
        note: 'Narenciye balı ilkbaharda, yayla/çiçek balı yaz sonunda süzülür.'
    },
    {
        name: 'Süt, Sürk & Tuzlu Yoğurt', emoji: '🐄', category: 'Canlı Hayvan & Süt', keyword: 'süt',
        districts: ['Antakya', 'Altınözü', 'Kırıkhan', 'Reyhanlı', 'Yayladağı', 'Kumlu'],
        months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], peak: [3, 4, 5],
        note: 'Yıl boyu tedarik edilebilir; süt verimi ilkbaharda zirve yapar (Sürk/çökelek üretimi).'
    },
    {
        name: 'Narenciye Fidanı & Sebze Fidesi', emoji: '🌱', category: 'Fide & Tohum', keyword: 'fide',
        districts: ['Dörtyol', 'Erzin', 'Samandağ', 'Antakya', 'Arsuz'],
        months: [1, 2, 3, 8, 9, 10], peak: [2, 9],
        note: 'Dikim öncesi dönemlerde talep artar. Sera üreticileri için Ağustos–Eylül fide dönemidir.'
    }
];

window.harvestSelectedMonth = new Date().getMonth() + 1;
window.harvestSelectedDistrict = '';
window.harvestSearchTerm = '';

window.initHarvestCalendar = function () {
    const monthsBox = document.getElementById('harvest-months');
    if (!monthsBox) return;

    // Ay çipleri
    monthsBox.innerHTML = '';
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.dataset.month = '0';
    allChip.innerText = 'Tüm Yıl';
    allChip.onclick = () => window.setHarvestMonth(0);
    monthsBox.appendChild(allChip);

    window.TR_MONTHS.forEach((m, idx) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.dataset.month = String(idx + 1);
        chip.innerText = m;
        chip.onclick = () => window.setHarvestMonth(idx + 1);
        monthsBox.appendChild(chip);
    });

    // İlçe seçimi
    const distSel = document.getElementById('harvest-district');
    if (distSel && distSel.options.length <= 1) {
        window.HATAY_DISTRICT_LIST.forEach(d => {
            const opt = document.createElement('option');
            opt.value = d;
            opt.innerText = d;
            distSel.appendChild(opt);
        });
    }

    window.renderHarvestCalendar();
};

window.setHarvestMonth = function (month) {
    window.harvestSelectedMonth = Number(month) || 0;
    window.renderHarvestCalendar();
};

window.onHarvestFilterChange = function () {
    const distSel = document.getElementById('harvest-district');
    const searchEl = document.getElementById('harvest-search');
    window.harvestSelectedDistrict = distSel ? distSel.value : '';
    window.harvestSearchTerm = searchEl ? searchEl.value.toLocaleLowerCase('tr-TR') : '';
    window.renderHarvestCalendar();
};

window.resetHarvestFilters = function () {
    window.harvestSelectedMonth = new Date().getMonth() + 1;
    window.harvestSelectedDistrict = '';
    window.harvestSearchTerm = '';
    const distSel = document.getElementById('harvest-district');
    const searchEl = document.getElementById('harvest-search');
    if (distSel) distSel.value = '';
    if (searchEl) searchEl.value = '';
    window.renderHarvestCalendar();
};

window.renderHarvestCalendar = function () {
    const list = document.getElementById('harvest-list');
    const summary = document.getElementById('harvest-summary');
    const monthsBox = document.getElementById('harvest-months');
    if (!list) return;

    // Ay çiplerinin aktif görünümü
    if (monthsBox) {
        Array.from(monthsBox.children).forEach(btn => {
            const isActive = Number(btn.dataset.month) === window.harvestSelectedMonth;
            btn.className = isActive
                ? 'bg-lux-dark text-lux-gold font-bold text-[11px] px-2.5 py-1.5 rounded-lg border border-lux-gold shadow-sm whitespace-nowrap transition'
                : 'bg-lux-bg hover:bg-lux-sage/30 text-lux-dark font-medium text-[11px] px-2.5 py-1.5 rounded-lg border border-gray-200 whitespace-nowrap transition';
        });
    }

    const month = window.harvestSelectedMonth;
    const district = window.harvestSelectedDistrict;
    const term = window.harvestSearchTerm;

    let data = window.HATAY_HARVEST_DATA.filter(p => {
        const matchesDistrict = !district || p.districts.includes(district);
        const haystack = `${p.name} ${p.category} ${p.keyword} ${p.districts.join(' ')}`.toLocaleLowerCase('tr-TR');
        const matchesTerm = !term || haystack.includes(term);
        const matchesMonth = !month || p.months.includes(month);
        return matchesDistrict && matchesTerm && matchesMonth;
    });

    // Seçili ayda zirve yapanlar üstte
    if (month) {
        data = data.sort((a, b) => (b.peak.includes(month) ? 1 : 0) - (a.peak.includes(month) ? 1 : 0));
    } else {
        data = data.sort((a, b) => a.months[0] - b.months[0]);
    }

    // Özet bandı
    if (summary) {
        const monthLabel = month ? `${window.TR_MONTHS[month - 1]} ayında` : 'Yıl boyunca';
        const nextMonth = month ? (month === 12 ? 1 : month + 1) : 0;
        const upcoming = nextMonth
            ? window.HATAY_HARVEST_DATA.filter(p =>
                p.months.includes(nextMonth) && !p.months.includes(month) &&
                (!district || p.districts.includes(district)))
            : [];

        summary.innerHTML = `
            <div class="flex flex-wrap items-center gap-2 justify-between">
                <p class="text-xs text-lux-dark font-semibold">
                    <i class="fa-solid fa-tractor text-lux-gold mr-1"></i>
                    ${district ? escapeHtml(district) + ' ilçesinde ' : 'Hatay genelinde '}${monthLabel}
                    <b class="text-lux-olive">${data.length} ürün</b> hasat / tedarik sezonunda.
                </p>
                ${upcoming.length ? `<p class="text-[11px] text-gray-500"><i class="fa-solid fa-forward text-lux-olive mr-1"></i><b>${window.TR_MONTHS[nextMonth - 1]}</b> ayında başlayacaklar: ${upcoming.slice(0, 4).map(u => escapeHtml(u.name)).join(', ')}${upcoming.length > 4 ? ' …' : ''}</p>` : ''}
            </div>
        `;
    }

    list.innerHTML = '';

    if (data.length === 0) {
        list.innerHTML = `<div class="text-center py-10 text-xs text-gray-400 bg-lux-bg/30 rounded-xl border border-dashed border-gray-300">
            Bu ay / ilçe / arama kriterinde hasat kaydı bulunamadı. "Tüm Yıl" seçeneğini deneyin.
        </div>`;
        return;
    }

    data.forEach(p => {
        const isPeakNow = month && p.peak.includes(month);
        const alertOn = (typeof window.isHarvestAlertOn === 'function') && window.isHarvestAlertOn(p.name);
        const listingCount = (window.listings || []).filter(l =>
            l.category === p.category &&
            (`${l.title} ${l.desc || ''}`.toLocaleLowerCase('tr-TR').includes(p.keyword.toLocaleLowerCase('tr-TR')))
        ).length;

        const row = document.createElement('div');
        row.className = `bg-white border ${isPeakNow ? 'border-lux-gold shadow-sm' : 'border-gray-200'} rounded-xl p-3.5 hover:border-lux-olive transition`;

        let monthBar = '<div class="grid grid-cols-12 gap-[2px] mt-2.5">';
        for (let m = 1; m <= 12; m++) {
            const isActive = p.months.includes(m);
            const isPeak = p.peak.includes(m);
            const isSelected = month === m;
            let cellClass = 'bg-gray-100 text-gray-400';
            if (isActive) cellClass = isPeak ? 'bg-lux-gold text-lux-dark font-extrabold' : 'bg-lux-sage/60 text-lux-dark font-semibold';
            monthBar += `<div title="${window.TR_MONTHS[m - 1]}${isPeak ? ' (Rekolte zirvesi)' : (isActive ? ' (Hasat var)' : ' (Sezon dışı)')}"
                class="text-center text-[8px] leading-none py-1.5 rounded ${cellClass} ${isSelected ? 'ring-2 ring-lux-dark' : ''}">
                ${window.currentLang === 'ar' ? m : window.TR_MONTHS_SHORT[m - 1]}
            </div>`;
        }
        monthBar += '</div>';

        row.innerHTML = `
            <div class="flex justify-between items-start gap-3 flex-wrap">
                <div class="min-w-0">
                    <span class="font-bold text-lux-dark text-xs">
                        ${p.emoji} ${escapeHtml(p.name)}
                        ${isPeakNow ? '<span class="bg-lux-gold text-lux-dark text-[8px] font-extrabold px-1.5 py-0.5 rounded ml-1 align-middle">REKOLTE ZİRVESİ</span>' : ''}
                    </span>
                    <span class="block text-[10px] text-gray-500 mt-0.5">
                        <i class="fa-solid fa-location-dot text-lux-gold"></i> ${p.districts.map(d => escapeHtml(d)).join(' · ')}
                    </span>
                    <span class="inline-block text-[9px] bg-lux-bg text-lux-dark font-semibold px-1.5 py-0.5 rounded mt-1 border border-gray-200">
                        ${categoryEmojis[p.category] || '📦'} ${escapeHtml(p.category)}
                    </span>
                    ${listingCount > 0 ? `<span class="inline-block text-[9px] bg-emerald-50 text-emerald-700 font-bold px-1.5 py-0.5 rounded mt-1 border border-emerald-200 ml-1">Vitrinde ${listingCount} ilan</span>` : ''}
                </div>
                <div class="flex gap-1.5 shrink-0 flex-wrap justify-end">
                    <button onclick="window.toggleHarvestAlert('${window.jsAttr(p.name)}')" title="Bu ürün hasat sezonuna girince gelen kutunuzdan haber verelim"
                        class="${alertOn ? 'bg-orange-500 text-white' : 'bg-orange-50 text-orange-700 border border-orange-300 hover:bg-orange-100'} text-[10px] font-bold px-2.5 py-1.5 rounded-lg transition whitespace-nowrap">
                        <i class="fa-solid ${alertOn ? 'fa-bell' : 'fa-bell-slash'} mr-0.5"></i> ${alertOn ? window.orontesT('hv.notifyOn', 'Bildirim Açık') : window.orontesT('hv.notify', 'Bana Haber Ver')}
                    </button>
                    <button onclick="window.harvestSearchListings('${window.jsAttr(p.category)}', '${window.jsAttr(p.keyword)}')" class="bg-lux-dark hover:bg-lux-olive text-white text-[10px] font-bold px-2.5 py-1.5 rounded-lg transition whitespace-nowrap">
                        <i class="fa-solid fa-magnifying-glass mr-0.5"></i> ${window.orontesT('hv.seeListings', 'İlanları Gör')}
                    </button>
                    <button onclick="window.harvestCreateRequest('${window.jsAttr(p.category)}', '${window.jsAttr(p.name)}')" class="bg-lux-gold hover:bg-[#ad9868] text-lux-dark text-[10px] font-bold px-2.5 py-1.5 rounded-lg transition whitespace-nowrap">
                        <i class="fa-solid fa-cart-shopping mr-0.5"></i> ${window.orontesT('hv.openRequest', 'Alım Talebi Aç')}
                    </button>
                </div>
            </div>
            ${monthBar}
            <p class="text-[10px] text-gray-500 mt-2 leading-relaxed"><i class="fa-solid fa-circle-info text-lux-sage mr-1"></i>${escapeHtml(p.note)}</p>
        `;
        list.appendChild(row);
    });
};

/* Takvimden vitrine köprü */
window.harvestSearchListings = function (category, keyword) {
    const catFilter = document.getElementById('category-filter');
    const searchInput = document.getElementById('search-input');
    const distFilter = document.getElementById('district-filter');

    if (catFilter) {
        const hasOption = Array.from(catFilter.options).some(o => o.value === category);
        catFilter.value = hasOption ? category : '';
    }
    if (searchInput) searchInput.value = keyword || '';
    if (distFilter && window.harvestSelectedDistrict) distFilter.value = window.harvestSelectedDistrict;

    window.filterListings();
    window.showToast(`🔎 "${keyword}" için vitrin ilanları listelendi.`, "success");
    window.goToSection('filter-section');
};

/* Takvimden alım talebine köprü */
window.harvestCreateRequest = function (category, productName) {
    const districts = window.harvestSelectedDistrict ? [window.harvestSelectedDistrict] : ['Tüm Hatay'];
    const monthText = window.harvestSelectedMonth ? ` (${window.TR_MONTHS[window.harvestSelectedMonth - 1]} teslim)` : '';
    window.openBuyRequestForm({
        category: category,
        title: `${productName} alınacaktır${monthText}`,
        districts: districts
    });
};

/* =========================================================================================
   BAŞLATMA
   ========================================================================================= */

window.startBuyRequestsListener();
window.initHarvestCalendar();
window.renderBrDistrictChips();

/* Hesabım modalı açıldığında alım taleplerini de tazele */
document.addEventListener('DOMContentLoaded', () => {
    if (typeof window.initHarvestCalendar === 'function') window.initHarvestCalendar();
});

/* =========================================================================================
   ORONTES — MODÜL 3 / BÖLÜM A
   • Çok dilli altyapı (Türkçe / Arapça + RTL)
   • Açılır-kapanır (collapsible) bölüm altyapısı
   • İnteraktif ilçe haritası
   • Güvenli inline-handler yardımcıları
   ========================================================================================= */

window.I18N_AR = {
    "bn.showcase": "المعرض",
    "bn.requests": "الطلبات",
    "bn.post": "أضف إعلانًا",
    "bn.group": "شراء جماعي",
    "bn.harvest": "الحصاد",
    "filter.more": "فلاتر أخرى: الترتيب، السعر، الخريطة، القريب مني",
    "welcome.reopen": "ماذا تريد أن تفعل؟",
    "welcome.title": "أهلاً بك! ماذا تريد أن تفعل؟",
    "welcome.sub": "سننقلك مباشرة إلى القسم المناسب. يمكنك التغيير لاحقًا من القائمة السفلية.",
    "welcome.buy": "أبحث عن منتج أو خدمة",
    "welcome.buySub": "حمضيات، زيت زيتون، أشغال يدوية، حرفيون، نقل...",
    "welcome.sell": "أريد بيع منتجي أو خدمتي",
    "welcome.sellSub": "أضف إعلانًا مجانيًا، وسيتواصل معك المشترون عبر واتساب.",
    "welcome.request": "لم أجد ما أبحث عنه، سأترك طلبًا",
    "welcome.requestSub": "اكتب ما تبحث عنه ودع المنتجين يرسلون لك العروض.",
    "welcome.group": "أريد الشراء بالجملة مع جيراني",
    "welcome.groupSub": "اجتمعوا واحصلوا على سعر الجملة.",
    "welcome.harvest": "أريد معرفة مواسم المنتجات",
    "welcome.harvestSub": "روزنامة الحصاد والمواسم في هاتاي.",
    "welcome.skip": "سأتصفح فقط",
    "nav.login": "تسجيل الدخول",
    "nav.register": "إنشاء حساب",
    "nav.account": "حسابي",
    "nav.newListing": "أضف إعلاناً",
    "nav.filter": "تصفية",
    "nav.showcase": "إعلانات المعرض",
    "nav.buyRequests": "طلبات الشراء (ماذا تبحث؟)",
    "nav.harvest": "روزنامة الحصاد والمواسم",
    "nav.groupBuy": "الشراء الجماعي",

    "hero.title": "سوق هاتاي المحلي وشبكة الخدمات",
    "hero.sub": "من المنتج والحرفي والصنايعي المحلي مباشرة إلى المشتري؛ سوق رقمي بدون عمولة.",

    "filter.searchPh": "ابحث عن منتج، زيت زيتون، حرفة يدوية، دهّان، نقل...",
    "filter.allCategories": "كل الفئات",
    "filter.allDistricts": "كل هاتاي (الأقضية)",
    "filter.newest": "الأحدث",
    "filter.oldest": "الأقدم",
    "filter.priceLow": "السعر: تصاعدي",
    "filter.priceHigh": "السعر: تنازلي",
    "filter.priceLabel": "السعر (ليرة):",
    "filter.minPh": "الأدنى",
    "filter.maxPh": "الأعلى",
    "filter.nearby": "الإعلانات القريبة مني",
    "filter.reset": "إعادة ضبط الفلاتر",
    "filter.districtMap": "🗺️ اختر القضاء من الخريطة",

    "list.title": "إعلانات المعرض",
    "list.found": "إعلان/خدمة",
    "list.empty": "لا توجد نتائج مطابقة لبحثك.",
    "card.review": "عرض التفاصيل",
    "card.getOffer": "اطلب عرض سعر",

    "detail.desc": "الوصف",
    "detail.location": "الموقع",
    "detail.owner": "صاحب الإعلان",
    "detail.contact": "تواصل",
    "detail.share": "مشاركة",
    "detail.report": "إبلاغ",
    "detail.offerTitle": "أرسل عرض سعر / طلب تواصل",
    "detail.sendOffer": "إرسال الطلب",
    "detail.story": "قصة المنتِج",
    "detail.video": "شاهد فيديو المنتِج",
    "detail.qr": "رمز QR",
    "detail.shareCard": "بطاقة المشاركة ورمز QR",
    "detail.problem": "الإبلاغ عن مشكلة",

    "br.title": "طلبات الشراء — \"ماذا تبحث؟\"",
    "br.sub": "تجار الجملة وأصحاب المطاعم والفنادق والأسواق والمصدّرون يكتبون ما يبحثون عنه هنا؛ والمنتجون يرسلون عروضهم مباشرة.",
    "br.create": "أنشئ طلب شراء",
    "br.searchPh": "ابحث في طلبات الشراء: يوسفي، زيت زيتون، فلفل...",
    "br.detail": "التفاصيل",
    "br.giveOffer": "قدّم عرضاً",
    "br.empty": "لا توجد طلبات شراء بهذه المعايير.",
    "br.supplySend": "إرسال عرض التوريد",

    "hv.title": "روزنامة الحصاد والمواسم في هاتاي",
    "hv.thisMonth": "العودة لهذا الشهر",
    "hv.searchPh": "ابحث عن منتج: زيتون، يوسفي، غار، فلفل، عسل...",
    "hv.seeListings": "عرض الإعلانات",
    "hv.openRequest": "أنشئ طلب شراء",
    "hv.notify": "أعلمني",
    "hv.notifyOn": "التنبيه مفعّل",
    "hv.hide": "إخفاء",
    "hv.show": "إظهار",

    "gb.title": "الشراء الجماعي — \"لنشترِ معاً\"",
    "gb.sub": "عدة مشترين صغار يجتمعون على منتج واحد للوصول إلى سعر الجملة. حدّد الكمية وانضم.",
    "gb.create": "افتح شراءً جماعياً",
    "gb.join": "انضم",
    "gb.joined": "أنت مشارك",
    "gb.target": "الهدف",
    "gb.collected": "المجمّع",
    "gb.participants": "مشارك",
    "gb.reached": "تم بلوغ الهدف",
    "gb.empty": "لا توجد حملة شراء جماعي حالياً.",

    "rate.send": "أرسل التقييم",
    "rate.verified": "عملية موثّقة",
    "rate.asSeller": "تقييمه كبائع",
    "rate.asBuyer": "تقييمه كمشتري",
    "dispute.title": "الإبلاغ عن مشكلة / نزاع",
    "dispute.send": "إرسال البلاغ",

    "sub.title": "طلب دوري / اشتراك",
    "sub.send": "أرسل طلب الاشتراك",

    "acc.myListings": "إعلاناتي",
    "acc.favorites": "المفضلة",
    "acc.myRequests": "طلبات الشراء الخاصة بي",

    "faq.title": "الأسئلة الشائعة",
    "support.title": "الدعم والتواصل",
    "legal.btn": "إخلاء المسؤولية القانونية",

    "form.storyLabel": "🌿 قصة المنتِج (اختياري)",
    "form.storyPh": "من أين يأتي هذا المنتج؟ كيف يُنتج؟ اكتب قصتك القصيرة...",
    "form.videoLabel": "🎥 رابط فيديو قصير (YouTube / Instagram)",
    "form.videoPh": "https://youtube.com/... أو رابط Instagram"
};

try { window.currentLang = localStorage.getItem('orontes_lang') || 'tr'; } catch (e) { window.currentLang = 'tr'; }

/* Türkçe metin daima fallback'tir; TR modunda çıktı birebir aynı kalır. */
window.orontesT = function (key, trText) {
    if (window.currentLang !== 'ar') return trText !== undefined ? trText : key;
    return window.I18N_AR[key] || (trText !== undefined ? trText : key);
};

window.applyLanguage = function (lang) {
    window.currentLang = (lang === 'ar') ? 'ar' : 'tr';
    try { localStorage.setItem('orontes_lang', window.currentLang); } catch (e) {}

    const isAr = window.currentLang === 'ar';
    document.documentElement.lang = isAr ? 'ar' : 'tr';
    document.documentElement.dir = isAr ? 'rtl' : 'ltr';
    document.body.classList.toggle('orontes-rtl', isAr);

    document.querySelectorAll('[data-i18n]').forEach(el => {
        if (!el.dataset.trText) el.dataset.trText = el.textContent;
        const key = el.getAttribute('data-i18n');
        el.textContent = isAr ? (window.I18N_AR[key] || el.dataset.trText) : el.dataset.trText;
    });

    document.querySelectorAll('[data-i18n-ph]').forEach(el => {
        if (!el.dataset.trPh) el.dataset.trPh = el.getAttribute('placeholder') || '';
        const key = el.getAttribute('data-i18n-ph');
        el.setAttribute('placeholder', isAr ? (window.I18N_AR[key] || el.dataset.trPh) : el.dataset.trPh);
    });

    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        if (!el.dataset.trTitle) el.dataset.trTitle = el.getAttribute('title') || '';
        const key = el.getAttribute('data-i18n-title');
        el.setAttribute('title', isAr ? (window.I18N_AR[key] || el.dataset.trTitle) : el.dataset.trTitle);
    });

    const trBtn = document.getElementById('lang-btn-tr');
    const arBtn = document.getElementById('lang-btn-ar');
    if (trBtn && arBtn) {
        trBtn.className = !isAr
            ? "px-2 py-1 rounded-lg text-[11px] font-bold bg-lux-gold text-lux-dark transition"
            : "px-2 py-1 rounded-lg text-[11px] font-semibold text-lux-sage hover:text-white transition";
        arBtn.className = isAr
            ? "px-2 py-1 rounded-lg text-[11px] font-bold bg-lux-gold text-lux-dark transition"
            : "px-2 py-1 rounded-lg text-[11px] font-semibold text-lux-sage hover:text-white transition";
    }

    // Aç/kapa butonlarının metni JS ile yazıldığı için dil değişiminde tazelenmeli
    [['harvest-collapse-btn', 'harvest-body'], ['gb-collapse-btn', 'groupbuys-body']].forEach(pair => {
        const btn = document.getElementById(pair[0]);
        const body = document.getElementById(pair[1]);
        if (!btn || !body) return;
        const label = btn.querySelector('span');
        if (label) label.innerText = body.classList.contains('hidden')
            ? window.orontesT('hv.show', 'Göster')
            : window.orontesT('hv.hide', 'Gizle');
    });

    try {
        if (typeof window.renderListings === 'function') window.renderListings();
        if (typeof window.renderBuyRequests === 'function') window.renderBuyRequests();
        if (typeof window.renderHarvestCalendar === 'function') window.renderHarvestCalendar();
        if (typeof window.renderGroupBuys === 'function') window.renderGroupBuys();
    } catch (e) { console.warn('Dil değişiminde yeniden çizim hatası:', e); }
};

window.t = window.orontesT;   // takma adı tam sürümle tazele

window.setLanguage = function (lang) {
    window.applyLanguage(lang);
    window.showToast(lang === 'ar' ? "تم تغيير اللغة إلى العربية." : "Site dili Türkçe olarak ayarlandı.", "success");
};

/* ------------------------------- AÇILIR / KAPANIR BÖLÜMLER ------------------------------- */

window.toggleCollapse = function (bodyId, btnId, storageKey) {
    const body = document.getElementById(bodyId);
    const btn = document.getElementById(btnId);
    if (!body) return;

    const willHide = !body.classList.contains('hidden');
    body.classList.toggle('hidden', willHide);

    if (btn) {
        const icon = btn.querySelector('i');
        const label = btn.querySelector('span');
        if (icon) icon.className = willHide ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-up';
        if (label) label.innerText = willHide ? window.orontesT('hv.show', 'Göster') : window.orontesT('hv.hide', 'Gizle');
    }

    if (storageKey) {
        try { localStorage.setItem(storageKey, willHide ? 'closed' : 'open'); } catch (e) {}
    }

    if (!willHide) {
        setTimeout(() => {
            if (window.districtMapInstance) window.districtMapInstance.invalidateSize();
        }, 220);
    }
};

window.restoreCollapseState = function (bodyId, btnId, storageKey, defaultOpen) {
    const body = document.getElementById(bodyId);
    const btn = document.getElementById(btnId);
    if (!body) return;

    let state = null;
    try { state = localStorage.getItem(storageKey); } catch (e) {}
    const shouldOpen = state ? (state === 'open') : !!defaultOpen;

    body.classList.toggle('hidden', !shouldOpen);
    if (btn) {
        const icon = btn.querySelector('i');
        const label = btn.querySelector('span');
        if (icon) icon.className = shouldOpen ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
        if (label) label.innerText = shouldOpen ? window.orontesT('hv.hide', 'Gizle') : window.orontesT('hv.show', 'Göster');
    }
};

/* ------------------------------- İNTERAKTİF İLÇE HARİTASI ------------------------------- */

window.districtMapInstance = null;

window.toggleDistrictMap = function () {
    const panel = document.getElementById('district-map-panel');
    if (!panel) return;
    const willOpen = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willOpen);

    const btn = document.getElementById('district-map-btn');
    if (btn) {
        btn.className = willOpen
            ? "bg-lux-dark text-white px-3 py-2 rounded-xl transition text-xs font-semibold whitespace-nowrap"
            : "bg-lux-bg hover:bg-gray-200 text-gray-600 px-3 py-2 rounded-xl transition text-xs font-semibold whitespace-nowrap";
    }

    if (willOpen) setTimeout(() => window.renderDistrictMap(), 150);
};

window.renderDistrictMap = function () {
    const el = document.getElementById('district-map');
    if (!el || typeof L === 'undefined') return;

    if (window.districtMapInstance) {
        window.districtMapInstance.remove();
        window.districtMapInstance = null;
    }

    window.districtMapInstance = L.map('district-map', { scrollWheelZoom: false }).setView([36.35, 36.2], 9);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '© OpenStreetMap'
    }).addTo(window.districtMapInstance);

    const activeDistrict = (document.getElementById('district-filter') || {}).value || '';

    Object.keys(districtCoords).forEach(district => {
        const coords = districtCoords[district];
        const count = (window.listings || []).filter(l => l.district === district).length;
        const brCount = (window.buyRequests || []).filter(r => {
            const ds = Array.isArray(r.districts) ? r.districts : [];
            return (r.status || 'Açık') === 'Açık' && (ds.includes(district) || ds.includes('Tüm Hatay') || ds.length === 0);
        }).length;

        const isActive = activeDistrict === district;
        const radius = 11 + Math.min(count, 12) * 1.6;

        const marker = L.circleMarker(coords, {
            radius: radius,
            color: isActive ? '#07332c' : '#485b46',
            weight: isActive ? 3 : 1.5,
            fillColor: count > 0 ? '#bca879' : '#afb7ac',
            fillOpacity: count > 0 ? 0.85 : 0.45
        }).addTo(window.districtMapInstance);

        marker.bindTooltip(`${district} · ${count} ilan`, { direction: 'top', offset: [0, -4] });
        marker.bindPopup(`
            <div style="text-align:center; min-width:150px;">
                <b style="font-size:13px; color:#07332c;">${escapeHtml(district)}</b><br>
                <span style="font-size:11px; color:#485b46;">${count} vitrin ilanı</span><br>
                <span style="font-size:11px; color:#8a6d3b;">${brCount} açık alım talebi</span><br>
                <button onclick="window.selectDistrictFromMap('${escapeHtml(district)}')" style="margin-top:7px; padding:5px 10px; background:#07332c; color:#bca879; border:none; border-radius:6px; cursor:pointer; font-size:11px; font-weight:bold; width:100%;">
                    Bu ilçenin ilanlarını gör
                </button>
            </div>
        `);

        marker.on('click', () => marker.openPopup());
    });

    setTimeout(() => {
        if (window.districtMapInstance) window.districtMapInstance.invalidateSize();
    }, 250);
};

window.selectDistrictFromMap = function (district) {
    const distFilter = document.getElementById('district-filter');
    if (distFilter) distFilter.value = district;
    window.filterListings();
    window.showToast(`📍 ${district} ilçesinin ilanları listelendi.`, "success");
    window.goToSection('listings-grid');
    if (window.districtMapInstance) window.renderDistrictMap();
};

/* ------------------------------- TEKLİF TÜRÜ ROZETİ ------------------------------- */

window.getOfferKindBadge = function (offerKind, isIncoming) {
    if (offerKind === 'supply') {
        return isIncoming
            ? '<span class="text-[10px] bg-emerald-200 text-emerald-900 px-1.5 py-0.5 rounded"><i class="fa-solid fa-cart-shopping mr-0.5"></i> ALIM TALEBİME TEDARİK TEKLİFİ</span>'
            : '<span class="text-[10px] bg-lux-olive text-white px-1.5 py-0.5 rounded"><i class="fa-solid fa-truck-field mr-0.5"></i> GÖNDERDİĞİM TEDARİK TEKLİFİ</span>';
    }
    if (offerKind === 'subscription') {
        return isIncoming
            ? '<span class="text-[10px] bg-indigo-200 text-indigo-900 px-1.5 py-0.5 rounded"><i class="fa-solid fa-rotate mr-0.5"></i> DÜZENLİ SİPARİŞ TALEBİ</span>'
            : '<span class="text-[10px] bg-indigo-600 text-white px-1.5 py-0.5 rounded"><i class="fa-solid fa-rotate mr-0.5"></i> GÖNDERDİĞİM ABONELİK TALEBİ</span>';
    }
    if (offerKind === 'group') {
        return isIncoming
            ? '<span class="text-[10px] bg-lux-gold text-lux-dark px-1.5 py-0.5 rounded"><i class="fa-solid fa-people-group mr-0.5"></i> TOPLU ALIMIMA TEKLİF</span>'
            : '<span class="text-[10px] bg-lux-olive text-white px-1.5 py-0.5 rounded"><i class="fa-solid fa-people-group mr-0.5"></i> TOPLU ALIMA TEKLİFİM</span>';
    }
    return isIncoming
        ? '<span class="text-[10px] bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded">GELEN TALEP</span>'
        : '<span class="text-[10px] bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded">GÖNDERDİĞİM TALEP</span>';
};

/* =========================================================================================
   ORONTES — MODÜL 3 / BÖLÜM B
   • İşlem sonrası ÇİFT TARAFLI puanlama (alıcı ⇄ satıcı, doğrulanmış işlem rozeti)
   • Anlaşmazlık / "Sorun Bildir" akışı
   • Otomatik paylaşım kartı görseli + yazdırılabilir QR afişi
   • Derin bağlantı (ilan/talep/kampanya linki)
   • Üretici hikayesi & kısa video
   ========================================================================================= */

window.BUYER_REVIEW_BADGES = ["Hızlı Ödeme", "Net İletişim", "Sözünde Durdu", "Sorunsuz Teslim Aldı", "Tekrar Çalışılır", "Dürüst Alıcı"];

window.activeRatingTarget = null;
window.ratingSelectedScore = 0;
window.ratingSelectedBadges = new Set();

window.openRatingModal = function (targetUid, targetName, role, dealId) {
    if (!window.currentUser) {
        window.showToast("Değerlendirme için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }
    if (targetUid === window.currentUser.uid) {
        window.showToast("Kendinizi değerlendiremezsiniz.", "error");
        return;
    }

    window.activeRatingTarget = { uid: targetUid, name: targetName, role: role || 'seller', dealId: dealId || null };
    const isSellerTarget = (role || 'seller') !== 'buyer';

    document.getElementById('rating-modal-title').innerText = isSellerTarget
        ? window.orontesT('rate.asSeller', 'Satıcıyı Değerlendir')
        : window.orontesT('rate.asBuyer', 'Alıcıyı Değerlendir');
    document.getElementById('rating-target-name').innerText = targetName || 'Kullanıcı';
    document.getElementById('rating-deal-note').classList.toggle('hidden', !dealId);

    const commentEl = document.getElementById('rating-comment');
    if (commentEl) commentEl.value = '';

    window.ratingSelectedScore = 0;
    window.ratingSelectedBadges = new Set();

    get(ref(db, `ratings/${targetUid}/${window.currentUser.uid}`)).then(snap => {
        if (snap.exists()) {
            const prev = snap.val();
            window.ratingSelectedScore = prev.score || 0;
            window.ratingSelectedBadges = new Set(prev.badges || []);
            if (commentEl) commentEl.value = prev.comment || '';
            window.renderRatingStars();
            window.renderRatingBadges(isSellerTarget);
        }
    }).catch(() => {});

    window.renderRatingStars();
    window.renderRatingBadges(isSellerTarget);
    document.getElementById('rating-modal').classList.remove('hidden');
};

window.closeRatingModal = function () {
    document.getElementById('rating-modal').classList.add('hidden');
    window.activeRatingTarget = null;
};

window.renderRatingStars = function () {
    const box = document.getElementById('rating-stars');
    if (!box) return;
    box.innerHTML = '';
    for (let i = 1; i <= 5; i++) {
        const star = document.createElement('span');
        star.innerText = i <= window.ratingSelectedScore ? '★' : '☆';
        star.style.color = i <= window.ratingSelectedScore ? '#bca879' : '#c7c7c7';
        star.style.cursor = 'pointer';
        star.style.fontSize = '30px';
        star.style.lineHeight = '1';
        star.onclick = () => { window.ratingSelectedScore = i; window.renderRatingStars(); };
        box.appendChild(star);
    }
};

window.renderRatingBadges = function (isSellerTarget) {
    const box = document.getElementById('rating-badges');
    if (!box) return;
    box.innerHTML = '';
    const list = isSellerTarget ? window.AVAILABLE_REVIEW_BADGES : window.BUYER_REVIEW_BADGES;

    list.forEach(badge => {
        const el = document.createElement('span');
        el.innerText = badge;
        const selected = window.ratingSelectedBadges.has(badge);
        el.className = `cursor-pointer text-[10px] px-2 py-1 rounded-full border transition-all ${selected ? 'bg-lux-dark text-lux-gold border-lux-gold font-bold' : 'bg-lux-bg hover:bg-gray-200 text-lux-dark border-lux-olive font-medium'}`;
        el.onclick = () => {
            if (window.ratingSelectedBadges.has(badge)) window.ratingSelectedBadges.delete(badge);
            else window.ratingSelectedBadges.add(badge);
            window.renderRatingBadges(isSellerTarget);
        };
        box.appendChild(el);
    });
};

window.submitTwoWayRating = async function () {
    if (!window.currentUser || !window.activeRatingTarget) return;
    if (!window.ratingSelectedScore) {
        window.showToast("Lütfen önce bir yıldız seçin.", "warning");
        return;
    }

    const btn = document.getElementById('rating-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = "Gönderiliyor..."; }

    const target = window.activeRatingTarget;
    try {
        await update(ref(db, `ratings/${target.uid}/${window.currentUser.uid}`), {
            score: window.ratingSelectedScore,
            badges: Array.from(window.ratingSelectedBadges),
            comment: (document.getElementById('rating-comment').value || '').trim() || null,
            role: target.role,
            dealId: target.dealId || null,
            verified: !!target.dealId,
            raterName: window.userExtraData.username || window.currentUser.displayName || 'Kullanıcı',
            date: Date.now()
        });

        if (target.dealId) {
            const flagField = target.role === 'buyer' ? 'sellerRated' : 'buyerRated';
            try { await update(ref(db, `offers/${target.dealId}`), { [flagField]: true }); } catch (e) {}
        }

        window.showToast("⭐ Değerlendirmeniz kaydedildi. Teşekkürler!", "success");
        window.closeRatingModal();

        const offersTab = document.getElementById('tab-content-offers');
        if (offersTab && !offersTab.classList.contains('hidden') && typeof window.loadIncomingOffers === 'function') {
            window.loadIncomingOffers();
        }
        if (window.activeSellerUid === target.uid && typeof window.loadSellerProfileBox === 'function') {
            window.loadSellerProfileBox(target.uid);
        }
    } catch (err) {
        window.showToast("Değerlendirme kaydedilemedi: " + err.message, "error");
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = window.orontesT('rate.send', 'Değerlendirmeyi Gönder'); }
    }
};

/* Satıcı profilinde rol bazlı (satıcı/alıcı) puan dökümü ve yorumlar */
window.renderSellerRoleStats = async function (uid) {
    const box = document.getElementById('seller-profile-roles');
    if (!box) return;
    box.innerHTML = '';

    try {
        const snap = await get(ref(db, 'ratings/' + uid));
        const data = snap.val() || {};
        const all = Object.values(data);
        if (all.length === 0) return;

        const sellerR = all.filter(r => (r.role || 'seller') !== 'buyer' && typeof r.score === 'number');
        const buyerR = all.filter(r => r.role === 'buyer' && typeof r.score === 'number');
        const verified = all.filter(r => r.verified).length;

        const avg = arr => arr.length ? (arr.reduce((a, b) => a + b.score, 0) / arr.length).toFixed(1) : null;
        const sAvg = avg(sellerR);
        const bAvg = avg(buyerR);

        let html = '<div class="flex flex-wrap gap-2 mt-2">';
        if (sAvg) html += `<span class="bg-lux-olive/40 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg border border-lux-gold/30">🛒 ${window.orontesT('rate.asSeller', 'Satıcı puanı')}: ★ ${sAvg} (${sellerR.length})</span>`;
        if (bAvg) html += `<span class="bg-lux-olive/40 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg border border-lux-gold/30">👤 ${window.orontesT('rate.asBuyer', 'Alıcı puanı')}: ★ ${bAvg} (${buyerR.length})</span>`;
        if (verified > 0) html += `<span class="bg-emerald-600 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg">✅ ${verified} ${window.orontesT('rate.verified', 'doğrulanmış işlem')}</span>`;
        html += '</div>';

        const comments = all.filter(r => r.comment).sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 4);
        if (comments.length) {
            html += '<div class="mt-3 space-y-1.5">';
            comments.forEach(c => {
                html += `<div class="bg-lux-olive/25 rounded-lg p-2 border border-lux-gold/20">
                    <span class="text-[10px] text-lux-gold font-bold">${'★'.repeat(c.score || 0)}${c.verified ? ' <span class="text-emerald-400">✅</span>' : ''} ${escapeHtml(c.raterName || 'Kullanıcı')}</span>
                    <p class="text-[11px] text-white/90 leading-snug mt-0.5">${escapeHtml(c.comment)}</p>
                </div>`;
            });
            html += '</div>';
        }

        box.innerHTML = html;
    } catch (err) { /* sessiz geç */ }
};

/* ------------------------- ANLAŞMAZLIK / SORUN BİLDİR ------------------------- */

window.activeDisputeContext = null;

window.openDisputeModal = function (dealId, counterpartyUid, counterpartyName, contextTitle) {
    if (!window.currentUser) {
        window.showToast("Sorun bildirmek için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }
    window.activeDisputeContext = {
        dealId: dealId || null,
        counterpartyUid: counterpartyUid || null,
        counterpartyName: counterpartyName || '',
        contextTitle: contextTitle || ''
    };
    document.getElementById('dispute-context').innerText = contextTitle
        ? `${contextTitle}${counterpartyName ? ' · ' + counterpartyName : ''}`
        : (counterpartyName || 'Genel bildirim');
    const form = document.getElementById('dispute-form');
    if (form) form.reset();
    document.getElementById('dispute-modal').classList.remove('hidden');
};

window.closeDisputeModal = function () {
    document.getElementById('dispute-modal').classList.add('hidden');
    window.activeDisputeContext = null;
};

window.handleDisputeSubmit = async function (e) {
    e.preventDefault();
    if (!window.currentUser || !window.activeDisputeContext) return;

    const btn = document.getElementById('dispute-submit-btn');
    btn.disabled = true;
    btn.innerText = "Gönderiliyor...";

    try {
        await push(ref(db, 'disputes'), {
            dealId: window.activeDisputeContext.dealId,
            counterpartyUid: window.activeDisputeContext.counterpartyUid,
            counterpartyName: window.activeDisputeContext.counterpartyName,
            contextTitle: window.activeDisputeContext.contextTitle,
            reporterUid: window.currentUser.uid,
            reporterName: window.userExtraData.username || window.currentUser.displayName || 'Kullanıcı',
            reporterEmail: window.currentUser.email,
            reporterPhone: window.userExtraData.phone || null,
            reason: document.getElementById('dispute-reason').value,
            desc: document.getElementById('dispute-desc').value,
            status: 'İnceleniyor',
            date: Date.now()
        });
        window.showToast("🛡️ Bildiriminiz ekibimize iletildi. En kısa sürede incelenecektir.", "success");
        window.closeDisputeModal();
    } catch (err) {
        window.showToast("Bildirim gönderilemedi: " + err.message, "error");
    } finally {
        btn.disabled = false;
        btn.innerText = window.orontesT('dispute.send', 'Bildirimi Gönder');
    }
};

/* ------------------------- DERİN BAĞLANTI ------------------------- */

window.getBaseUrl = function () {
    return window.location.origin + window.location.pathname;
};
window.getListingShareUrl = function (id) {
    return `${window.getBaseUrl()}?ilan=${encodeURIComponent(id)}`;
};
window.getBuyRequestShareUrl = function (id) {
    return `${window.getBaseUrl()}?talep=${encodeURIComponent(id)}`;
};
window.getGroupBuyShareUrl = function (id) {
    return `${window.getBaseUrl()}?birlikte=${encodeURIComponent(id)}`;
};

window.copyToClipboard = async function (text, successMsg) {
    try {
        await navigator.clipboard.writeText(text);
        window.showToast(successMsg || "Bağlantı kopyalandı!", "success");
    } catch (err) {
        const tmp = document.createElement('textarea');
        tmp.value = text;
        document.body.appendChild(tmp);
        tmp.select();
        try { document.execCommand('copy'); window.showToast(successMsg || "Bağlantı kopyalandı!", "success"); }
        catch (e) { window.showToast("Kopyalanamadı. Bağlantı: " + text, "warning"); }
        tmp.remove();
    }
};

window.handleDeepLink = async function () {
    const params = new URLSearchParams(window.location.search);
    const listingId = params.get('ilan');
    const requestId = params.get('talep');
    const groupId = params.get('birlikte');
    if (listingId) window.showView('vitrin', { scroll: false, push: false });
    else if (requestId) window.showView('talepler', { scroll: false, push: false });
    else if (groupId) window.showView('birlikte', { scroll: false, push: false });

    if (listingId) {
        let item = window.findListing(listingId);
        if (!item) {
            try {
                const snap = await get(ref(db, 'listings/' + listingId));
                if (snap.exists()) {
                    item = { id: listingId, ...snap.val() };
                    window.extraListings[listingId] = item;
                    window.listings = [...(window.listings || []), item];
                }
            } catch (e) {}
        }
        if (item) window.openDetailModal(listingId);
        else window.showToast("Bağlantıdaki ilan bulunamadı veya kaldırılmış.", "warning");
        return;
    }

    if (requestId) {
        let rq = (window.buyRequests || []).find(r => r.id === requestId);
        if (!rq) {
            try {
                const snap = await get(ref(db, 'buyRequests/' + requestId));
                if (snap.exists()) {
                    rq = { id: requestId, ...snap.val() };
                    window.buyRequests = [...(window.buyRequests || []), rq];
                }
            } catch (e) {}
        }
        if (rq) window.openBuyRequestDetail(requestId);
        else window.showToast("Bağlantıdaki alım talebi bulunamadı.", "warning");
        return;
    }

    if (groupId) {
        let gb = (window.groupBuys || []).find(g => g.id === groupId);
        if (!gb) {
            try {
                const snap = await get(ref(db, 'groupBuys/' + groupId));
                if (snap.exists()) {
                    gb = { id: groupId, ...snap.val() };
                    window.groupBuys = [...(window.groupBuys || []), gb];
                }
            } catch (e) {}
        }
        if (gb) window.openGroupBuyDetail(groupId);
        else window.showToast("Bağlantıdaki toplu alım bulunamadı.", "warning");
    }
};

/* ------------------------- PAYLAŞIM KARTI & QR ------------------------- */

window.shareCardCanvas = null;
window.activeShareListingId = null;

window.loadImageForCanvas = function (src) {
    return new Promise((resolve) => {
        if (!src) { resolve(null); return; }
        const img = new Image();
        if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
};

window.wrapCanvasText = function (ctx, text, maxWidth, maxLines) {
    const words = String(text || '').split(/\s+/);
    const lines = [];
    let line = '';
    words.forEach(w => {
        const test = line ? line + ' ' + w : w;
        if (ctx.measureText(test).width > maxWidth && line) {
            lines.push(line);
            line = w;
        } else {
            line = test;
        }
    });
    if (line) lines.push(line);
    if (maxLines && lines.length > maxLines) {
        const cut = lines.slice(0, maxLines);
        cut[maxLines - 1] = cut[maxLines - 1].replace(/\s+\S*$/, '') + '…';
        return cut;
    }
    return lines;
};

window.makeQrCanvas = function (text, size) {
    if (typeof QRCode === 'undefined') return null;
    try {
        const holder = document.createElement('div');
        holder.style.display = 'none';
        document.body.appendChild(holder);
        new QRCode(holder, {
            text: text,
            width: size,
            height: size,
            colorDark: '#07332c',
            colorLight: '#ffffff',
            correctLevel: QRCode.CorrectLevel.M
        });
        const canvas = holder.querySelector('canvas');
        let result = null;
        if (canvas) {
            result = document.createElement('canvas');
            result.width = size;
            result.height = size;
            result.getContext('2d').drawImage(canvas, 0, 0, size, size);
        }
        holder.remove();
        return result;
    } catch (err) {
        console.warn('QR üretilemedi:', err);
        return null;
    }
};

/* 1080x1350 sosyal medya / WhatsApp paylaşım kartı */
window.buildShareCard = async function (item) {
    const W = 1080, H = 1350;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#07332c';
    ctx.fillRect(0, 0, W, H);

    const imgH = 720;
    const posterSrc = window.hasRealImage(item) ? item.image
        : (item.hasFullImage ? await window.loadFullImage(item) : (window.isValidThumb(item.thumb) ? item.thumb : null));
    const img = await window.loadImageForCanvas(posterSrc);
    if (img) {
        const scale = Math.max(W / img.width, imgH / img.height);
        const dw = img.width * scale, dh = img.height * scale;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, W, imgH);
        ctx.clip();
        ctx.drawImage(img, (W - dw) / 2, (imgH - dh) / 2, dw, dh);
        ctx.restore();
    } else {
        const grd = ctx.createLinearGradient(0, 0, W, imgH);
        grd.addColorStop(0, '#485b46');
        grd.addColorStop(1, '#07332c');
        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, W, imgH);
        ctx.font = '160px serif';
        ctx.textAlign = 'center';
        ctx.fillText(categoryEmojis[item.category] || '📦', W / 2, imgH / 2 + 55);
        ctx.textAlign = 'left';
    }

    const fade = ctx.createLinearGradient(0, imgH - 240, 0, imgH);
    fade.addColorStop(0, 'rgba(7,51,44,0)');
    fade.addColorStop(1, 'rgba(7,51,44,0.95)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, imgH - 240, W, 240);

    // Logo kutusu: genişlik yazıya göre, sağ ve sol boşluk eşit
    ctx.font = '900 50px Inter, Segoe UI, system-ui, sans-serif';
    const logoPad = 28;
    const logoW = Math.ceil(ctx.measureText('ORONTES').width) + logoPad * 2;
    ctx.fillStyle = '#bca879';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(56, 56, logoW, 92, 22); else ctx.rect(56, 56, logoW, 92);
    ctx.fill();
    ctx.fillStyle = '#07332c';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ORONTES', 56 + logoW / 2, 104);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    let bx = 56;
    const by = 176;
    const drawTag = (text, bg, fg) => {
        ctx.font = '700 30px Inter, Segoe UI, system-ui, sans-serif';
        const w = ctx.measureText(text).width + 40;
        ctx.fillStyle = bg;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, w, 54, 14); else ctx.rect(bx, by, w, 54);
        ctx.fill();
        ctx.fillStyle = fg;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + 20, by + 28);
        ctx.textBaseline = 'alphabetic';
        bx += w + 14;
    };
    if (typeof window.isProducerVerified === 'function' && window.isProducerVerified(item.uid)) drawTag('✓ DOĞRULANMIŞ ÜRETİCİ', '#07332c', '#bca879');
    if (item.isUrgent) drawTag('ACİL', '#dc2626', '#ffffff');
    if (item.businessType === 'Toptancı') drawTag('TOPTANCI', '#485b46', '#ffffff');
    if (item.harvestDate) drawTag('ÖN SİPARİŞ', '#f97316', '#ffffff');

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 62px Inter, Segoe UI, system-ui, sans-serif';
    const titleLines = window.wrapCanvasText(ctx, item.title, W - 300, 2);
    let ty = 830;
    titleLines.forEach(l => { ctx.fillText(l, 60, ty); ty += 76; });

    ctx.fillStyle = '#afb7ac';
    ctx.font = '400 36px Inter, Segoe UI, system-ui, sans-serif';
    const loc = (item.outsideHatay ? '' : 'Hatay / ') + (window.getListingLocationText(item) || '');
    ctx.fillText('📍 ' + loc, 60, ty + 8);
    ctx.fillText('👤 ' + String(item.seller || ''), 60, ty + 62);

    ctx.fillStyle = '#bca879';
    ctx.font = '900 96px Inter, Segoe UI, system-ui, sans-serif';
    const priceText = `${item.price} TL`;
    ctx.fillText(priceText, 60, 1180);
    if (item.unit) {
        const priceW = ctx.measureText(priceText).width;
        ctx.fillStyle = '#afb7ac';
        ctx.font = '500 38px Inter, Segoe UI, system-ui, sans-serif';
        ctx.fillText('/ ' + item.unit, 76 + priceW, 1180);
    }

    const qr = window.makeQrCanvas(window.getListingShareUrl(item.id), 200);
    if (qr) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(806, 1046, 224, 224, 18); else ctx.rect(806, 1046, 224, 224);
        ctx.fill();
        ctx.drawImage(qr, 818, 1058, 200, 200);
    }

    ctx.fillStyle = 'rgba(72,91,70,0.55)';
    ctx.fillRect(0, 1274, W, 76);
    ctx.fillStyle = '#afb7ac';
    ctx.font = '600 30px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('ORONTES · Hatay Yerel Pazaryeri — komisyonsuz, doğrudan üreticiden', 60, 1312);
    ctx.textBaseline = 'alphabetic';

    return canvas;
};

/* Fiziksel tezgah / dükkan için yazdırılabilir QR afişi */
window.buildQrPoster = async function (item) {
    const W = 1080, H = 1440;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#07332c';
    ctx.fillRect(0, 0, W, 220);
    ctx.fillStyle = '#bca879';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(375, 62, 330, 96, 22); else ctx.rect(375, 62, 330, 96);
    ctx.fill();
    ctx.fillStyle = '#07332c';
    ctx.font = '900 52px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ORONTES', 540, 112);

    ctx.fillStyle = '#07332c';
    ctx.font = '800 56px Inter, Segoe UI, system-ui, sans-serif';
    const lines = window.wrapCanvasText(ctx, item.title, W - 160, 2);
    let ty = 320;
    lines.forEach(l => { ctx.fillText(l, W / 2, ty); ty += 68; });

    ctx.fillStyle = '#485b46';
    ctx.font = '900 78px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(`${item.price} TL${item.unit ? ' / ' + item.unit : ''}`, W / 2, ty + 40);

    const qr = window.makeQrCanvas(window.getListingShareUrl(item.id), 560);
    if (qr) {
        ctx.strokeStyle = '#bca879';
        ctx.lineWidth = 8;
        ctx.strokeRect(256, ty + 110, 568, 568);
        ctx.drawImage(qr, 260, ty + 114, 560, 560);
    } else {
        ctx.fillStyle = '#888888';
        ctx.font = '400 34px Inter, sans-serif';
        ctx.fillText('QR oluşturulamadı', W / 2, ty + 380);
    }

    ctx.fillStyle = '#07332c';
    ctx.font = '700 44px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText('Telefonunuzla okutun,', W / 2, ty + 760);
    ctx.fillText('ilanın tamamını görün 📱', W / 2, ty + 818);

    ctx.fillStyle = '#485b46';
    ctx.font = '400 32px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText('📍 ' + ((item.outsideHatay ? '' : 'Hatay / ') + (window.getListingLocationText(item) || '')), W / 2, ty + 890);
    ctx.fillText('👤 ' + String(item.seller || ''), W / 2, ty + 940);

    ctx.fillStyle = '#07332c';
    ctx.fillRect(0, H - 90, W, 90);
    ctx.fillStyle = '#afb7ac';
    ctx.font = '600 28px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText('ORONTES · Hatay Yerel Pazaryeri ve Hizmet Ağı', W / 2, H - 36);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    return canvas;
};

window.openShareCardModal = async function (listingId) {
    const id = listingId || window.activeListingId;
    let item = window.findListing(id);

    // İlan yerel listede yoksa (örn. QR/derin bağlantıyla açıldıysa) doğrudan çek
    if (!item && id) {
        try {
            const snap = await get(ref(db, 'listings/' + id));
            if (snap.exists()) item = { id: id, ...snap.val() };
        } catch (e) { console.warn('İlan çekilemedi:', e); }
    }
    if (!item) { window.showToast("İlan bulunamadı.", "error"); return; }

    window.activeShareListingId = id;
    window.activeShareItem = item;

    const modal = document.getElementById('share-card-modal');
    const cardBox = document.getElementById('share-card-preview');
    const qrBox = document.getElementById('share-qr-preview');
    const linkEl = document.getElementById('share-link-text');

    cardBox.innerHTML = `<div class="text-center py-10 text-xs text-gray-400"><i class="fa-solid fa-spinner fa-spin text-xl block mb-2"></i>Paylaşım kartı hazırlanıyor...</div>`;
    qrBox.innerHTML = '';
    if (linkEl) linkEl.value = window.getListingShareUrl(id);
    modal.classList.remove('hidden');

    try {
        const cardCanvas = await window.buildShareCard(item);
        cardBox.innerHTML = '';
        cardCanvas.className = 'w-full rounded-xl border border-gray-200 shadow-sm';
        cardBox.appendChild(cardCanvas);
        window.shareCardCanvas = cardCanvas;
    } catch (err) {
        console.warn('Paylaşım kartı hatası:', err);
        cardBox.innerHTML = `<div class="text-center py-8 text-xs text-red-500">Paylaşım kartı oluşturulamadı. Görsel farklı bir sunucudan geliyorsa tarayıcı engelliyor olabilir.</div>`;
    }

    const qrCanvas = window.makeQrCanvas(window.getListingShareUrl(id), 200);
    if (qrCanvas) {
        qrCanvas.className = 'rounded-lg border border-gray-200 mx-auto';
        qrBox.appendChild(qrCanvas);
    } else {
        qrBox.innerHTML = `<p class="text-[11px] text-gray-400 text-center">QR kütüphanesi yüklenemedi.</p>`;
    }
};

window.closeShareCardModal = function () {
    document.getElementById('share-card-modal').classList.add('hidden');
};

window.downloadCanvasImage = function (canvas, filename) {
    if (!canvas) { window.showToast("Görsel henüz hazır değil.", "warning"); return; }
    canvas.toBlob(blob => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        window.showToast("Görsel indirildi. WhatsApp/Instagram'da paylaşabilirsiniz!", "success");
    }, 'image/png');
};

window.safeFileName = function (text, fallback) {
    const clean = String(text || '').replace(/[^a-zA-Z0-9ğüşıöçĞÜŞİÖÇ ]/g, '').slice(0, 40).trim().replace(/\s+/g, '-');
    return clean || fallback;
};

window.getActiveShareItem = function () {
    return window.activeShareItem
        || window.findListing(window.activeShareListingId)
        || null;
};

window.downloadShareCard = function () {
    const item = window.getActiveShareItem();
    window.downloadCanvasImage(window.shareCardCanvas, `orontes-${window.safeFileName(item && item.title, 'ilan')}.png`);
};

window.downloadQrPoster = async function () {
    const item = window.getActiveShareItem();
    if (!item) return;
    window.showToast("QR afişi hazırlanıyor...", "warning");
    try {
        const poster = await window.buildQrPoster(item);
        window.downloadCanvasImage(poster, `orontes-qr-afis-${window.safeFileName(item.title, 'ilan')}.png`);
    } catch (err) {
        window.showToast("QR afişi oluşturulamadı.", "error");
    }
};

/* Mobilde görseli doğrudan WhatsApp/Instagram'a gönderir */
window.nativeShareCard = async function () {
    const item = window.getActiveShareItem();
    if (!item) return;
    const url = window.getListingShareUrl(item.id);
    const text = `📌 ${item.title}\n💰 ${item.price} TL${item.unit ? ' / ' + item.unit : ''}\n📍 ${(item.outsideHatay ? '' : 'Hatay / ') + window.getListingLocationText(item)}\n\nORONTES'te görüntüle: ${url}`;

    try {
        if (window.shareCardCanvas && navigator.canShare) {
            const blob = await new Promise(res => window.shareCardCanvas.toBlob(res, 'image/png'));
            const file = new File([blob], 'orontes-ilan.png', { type: 'image/png' });
            if (navigator.canShare({ files: [file] })) {
                await navigator.share({ files: [file], title: item.title, text: text });
                return;
            }
        }
        if (navigator.share) {
            await navigator.share({ title: item.title, text: text, url: url });
            return;
        }
        window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
    }
};

window.copyShareLink = function () {
    const item = window.getActiveShareItem();
    if (!item) return;
    window.copyToClipboard(window.getListingShareUrl(item.id), "İlan bağlantısı kopyalandı!");
};

/* ------------------------- ÜRETİCİ HİKAYESİ / VİDEO ------------------------- */

window.getYoutubeId = function (url) {
    if (!url) return null;
    const m = String(url).match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
    return m ? m[1] : null;
};

window.renderProducerStory = function (item) {
    const box = document.getElementById('detail-story-box');
    const textEl = document.getElementById('detail-story-text');
    const videoBox = document.getElementById('detail-video-box');
    if (!box || !textEl || !videoBox) return;

    const hasStory = !!(item.producerStory && String(item.producerStory).trim());
    const hasVideo = !!(item.videoUrl && String(item.videoUrl).trim());

    box.classList.toggle('hidden', !hasStory && !hasVideo);
    textEl.innerText = hasStory ? item.producerStory : '';
    textEl.classList.toggle('hidden', !hasStory);

    videoBox.innerHTML = '';
    if (hasVideo) {
        const ytId = window.getYoutubeId(item.videoUrl);
        if (ytId) {
            videoBox.innerHTML = `<div class="rounded-xl overflow-hidden border border-lux-olive/30 mt-2" style="position:relative; padding-top:56.25%;">
                <iframe src="https://www.youtube.com/embed/${escapeHtml(ytId)}" title="Üretici videosu" allowfullscreen loading="lazy"
                    style="position:absolute; top:0; left:0; width:100%; height:100%; border:0;"></iframe>
            </div>`;
        } else {
            videoBox.innerHTML = `<a href="${escapeHtml(item.videoUrl)}" target="_blank" rel="noopener"
                class="mt-2 inline-flex items-center gap-1.5 bg-lux-dark hover:bg-lux-olive text-white font-bold px-3 py-2 rounded-lg text-[11px] transition">
                <i class="fa-solid fa-circle-play"></i> ${window.orontesT('detail.video', 'Üretici videosunu izle')}
            </a>`;
        }
    }
};

/* İlan detayındaki yeni alanların bağlamını hazırlar */
window.setupDetailExtras = function (item) {
    const subBox = document.getElementById('detail-subscription-box');
    if (subBox) {
        const isOwn = window.currentUser && item.uid === window.currentUser.uid;
        subBox.classList.toggle('hidden', !!isOwn);
        const hint = document.getElementById('sub-accept-hint');
        if (hint) hint.classList.toggle('hidden', !item.acceptsSubscription);
        const qtyUnit = document.getElementById('sub-unit-label');
        if (qtyUnit) qtyUnit.innerText = item.unit || 'KG';

        // Önceki ilandan kalan değerleri temizle
        ['sub-qty', 'sub-start', 'sub-note'].forEach(fid => {
            const el = document.getElementById(fid);
            if (el) el.value = '';
        });
        const freqEl = document.getElementById('sub-frequency');
        if (freqEl) freqEl.value = 'Aylık';
    }

    const verifBadge = document.getElementById('detail-verified-badge');
    if (verifBadge && typeof window.getVerifiedFullBadge === 'function') {
        verifBadge.innerHTML = window.getVerifiedFullBadge(item.uid, false);
    }

    const problemBtn = document.getElementById('detail-problem-btn');
    if (problemBtn) {
        problemBtn.onclick = () => window.openDisputeModal(null, item.uid, item.seller || '', item.title || '');
    }

    const shareBtn = document.getElementById('detail-sharecard-btn');
    if (shareBtn) shareBtn.onclick = () => window.openShareCardModal(item.id);
};

/* =========================================================================================
   ORONTES — MODÜL 3 / BÖLÜM C
   • Hasat takviminde "Bana Haber Ver" bildirim kancası
   • Düzenli / abonelik siparişi
   • Toplu alım — "Birlikte Al"
   ========================================================================================= */

/* ------------------------- HASAT BİLDİRİMLERİ ------------------------- */

window.harvestAlertCount = 0;

window.harvestKey = function (name) {
    return String(name || '')
        .toLocaleLowerCase('tr-TR')
        .replace(/[.#$\[\]\/]/g, '')
        .replace(/[^a-z0-9çğıöşü]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60);
};

window.isHarvestAlertOn = function (productName) {
    const alerts = (window.userExtraData && window.userExtraData.harvestAlerts) || {};
    return !!alerts[window.harvestKey(productName)];
};

window.toggleHarvestAlert = async function (productName) {
    if (!window.currentUser) {
        window.showToast("Hasat bildirimi kurmak için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }

    const product = (window.HATAY_HARVEST_DATA || []).find(p => p.name === productName);
    if (!product) return;

    const key = window.harvestKey(productName);
    if (!window.userExtraData.harvestAlerts) window.userExtraData.harvestAlerts = {};

    try {
        if (window.userExtraData.harvestAlerts[key]) {
            await remove(ref(db, `users/${window.currentUser.uid}/harvestAlerts/${key}`));
            delete window.userExtraData.harvestAlerts[key];
            window.showToast(`🔕 "${productName}" hasat bildirimi kapatıldı.`, "success");
        } else {
            const payload = {
                name: product.name,
                category: product.category,
                keyword: product.keyword,
                months: product.months,
                peak: product.peak,
                district: window.harvestSelectedDistrict || null,
                createdAt: Date.now()
            };
            await update(ref(db, `users/${window.currentUser.uid}/harvestAlerts/${key}`), payload);
            window.userExtraData.harvestAlerts[key] = payload;
            window.showToast(`🔔 "${productName}" hasat sezonuna girince gelen kutunuzdan haber vereceğiz!`, "success");
        }
        window.renderHarvestCalendar();
        window.refreshHarvestAlertBadge();
    } catch (err) {
        window.showToast("Bildirim kaydedilemedi: " + err.message, "error");
    }
};

/* Gelen kutusuna basılacak hasat bildirim kartlarını üretir */
window.getHarvestNotifications = function () {
    const alerts = (window.userExtraData && window.userExtraData.harvestAlerts) || {};
    const now = new Date();
    const month = now.getMonth() + 1;
    const items = [];

    Object.keys(alerts).forEach(key => {
        const a = alerts[key];
        if (!a || !Array.isArray(a.months)) return;

        // Yalnızca ürün GERÇEKTEN hasat sezonundayken bildirim üretilir
        // (önceden "gelecek ay başlıyor" bildirimi de çıkıyordu).
        const inSeason = a.months.includes(month);
        if (!inSeason) return;

        // Bildirimin "olay tarihi" içinde bulunulan ayın ilk günüdür; böylece
        // gelen kutusu görüntülendikten sonra tekrar okunmamış sayılmaz.
        const eventDate = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

        items.push({
            id: 'harvest_' + key,
            key: 'harvest_' + key + '_' + now.getFullYear() + '-' + (now.getMonth() + 1),
            type: 'harvest_alert',
            productName: a.name,
            category: a.category,
            keyword: a.keyword,
            district: a.district || null,
            inSeason: inSeason,
            isPeak: Array.isArray(a.peak) && a.peak.includes(month),
            monthLabel: window.TR_MONTHS[month - 1],
            date: eventDate
        });
    });

    return items;
};

window.refreshHarvestAlertBadge = function () {
    const notifs = window.getHarvestNotifications();
    window.harvestAlertCount = notifs.filter(n => !window.isNotifSeen(n.key)).length;
    if (typeof window.updateNotificationBadge === 'function') window.updateNotificationBadge();

    // Yeşil kutu: her ürün için ayda yalnızca bir kez (sayfa yenilense de tekrar çıkmaz)
    notifs.forEach(n => {
        if (!n.inSeason) return;
        window.maybeToastOnce(
            n.key,
            `🌱 Takip ettiğiniz "${n.productName}" hasat sezonuna girdi! Gelen kutunuza bakın.`,
            "success"
        );
    });
};

/* ------------------------- DÜZENLİ / ABONELİK SİPARİŞİ ------------------------- */

window.submitSubscriptionRequest = async function () {
    if (!window.currentUser) {
        window.showToast("Düzenli sipariş talebi için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }

    const item = window.findListing(window.activeListingId);
    if (!item) return;

    if (item.uid === window.currentUser.uid) {
        window.showToast("Kendi ilanınıza abonelik talebi gönderemezsiniz.", "error");
        return;
    }

    const frequency = document.getElementById('sub-frequency').value;
    const qty = document.getElementById('sub-qty').value.trim();
    const start = document.getElementById('sub-start').value.trim();
    const note = document.getElementById('sub-note').value.trim();

    if (!qty) {
        window.showToast("Lütfen her teslimatta almak istediğiniz miktarı yazın.", "warning");
        return;
    }

    const btn = document.getElementById('sub-submit-btn');
    if (btn) { btn.disabled = true; btn.innerText = "Gönderiliyor..."; }

    try {
        await push(ref(db, 'offers'), {
            offerKind: 'subscription',
            listingId: item.id,
            listingTitle: item.title,
            sellerUid: item.uid,
            buyerUid: window.currentUser.uid,
            buyerName: window.userExtraData.username || window.currentUser.displayName || window.currentUser.email,
            buyerPhone: window.userExtraData.phone || 'Belirtilmedi',
            offeredPrice: item.price,
            frequency: frequency,
            subQty: qty,
            startDate: start || null,
            note: note ? `[DÜZENLİ SİPARİŞ] ${note}` : `[DÜZENLİ SİPARİŞ] ${frequency} · ${qty} ${item.unit || ''}`,
            status: 'Beklemede',
            date: Date.now()
        });

        window.showToast("🔁 Düzenli sipariş talebiniz iletildi! Satıcı onaylarsa periyodik tedarik başlar.", "success");
        document.getElementById('sub-qty').value = '';
        document.getElementById('sub-start').value = '';
        document.getElementById('sub-note').value = '';
    } catch (err) {
        window.showToast("Talep iletilemedi: " + err.message, "error");
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = window.orontesT('sub.send', 'Düzenli Sipariş Talebi Gönder'); }
    }
};

/* Alım talebi formunda "düzenli alım" seçilince periyot alanını göster */
window.toggleBrFrequency = function () {
    const cb = document.getElementById('br-recurring');
    const box = document.getElementById('br-frequency-box');
    if (!cb || !box) return;
    box.classList.toggle('hidden', !cb.checked);
};

/* ------------------------- TOPLU ALIM — "BİRLİKTE AL" ------------------------- */

window.groupBuys = [];
window.filteredGroupBuys = [];
window.gbOnlyOpen = true;
window.activeGroupBuyId = null;
window.activeGroupBuysListener = null;
window.activeGroupBuysQuery = null;
window.gbDistrictSelection = new Set(['Tüm Hatay']);

window.startGroupBuysListener = function () {
    try {
        const q = query(ref(db, 'groupBuys'), orderByChild('date'), limitToLast(80));

        if (window.activeGroupBuysQuery && window.activeGroupBuysListener) {
            off(window.activeGroupBuysQuery, 'value', window.activeGroupBuysListener);
        }

        window.activeGroupBuysQuery = q;
        window.activeGroupBuysListener = onValue(q, (snapshot) => {
            const items = [];
            snapshot.forEach(child => { items.push({ id: child.key, ...child.val() }); });
            items.sort((a, b) => (b.date || 0) - (a.date || 0));
            window.groupBuys = items;
            window.executeGroupBuyFilters();

            if (typeof window.updateMarqueeData === 'function') window.updateMarqueeData();

            const detailModal = document.getElementById('groupbuy-detail-modal');
            if (detailModal && !detailModal.classList.contains('hidden') && window.activeGroupBuyId) {
                window.openGroupBuyDetail(window.activeGroupBuyId, true);
            }
        }, (err) => {
            console.warn('Toplu alımlar okunamadı:', err);
            const grid = document.getElementById('groupbuys-grid');
            if (grid) {
                grid.innerHTML = `<div class="col-span-full text-center py-10 bg-white rounded-2xl border border-gray-200 text-gray-500 text-xs">
                    <i class="fa-solid fa-triangle-exclamation text-lux-gold text-xl block mb-2"></i>
                    <b class="text-lux-dark block mb-1">Toplu alım kampanyaları görüntülenemiyor.</b>
                    Lütfen birkaç saniye sonra sayfayı yenileyin.
                </div>`;
            }
        });
    } catch (err) {
        console.warn('Toplu alım dinleyicisi başlatılamadı:', err);
    }
};

window.getGroupBuyProgress = function (gb) {
    const parts = gb.participants || {};
    const collected = Object.values(parts).reduce((sum, p) => sum + (Number(p.qty) || 0), 0);
    const target = Number(gb.targetQty) || 0;
    const percent = target > 0 ? Math.min(100, Math.round((collected / target) * 100)) : 0;
    return { collected, target, percent, count: Object.keys(parts).length };
};

window.executeGroupBuyFilters = function () {
    const searchEl = document.getElementById('gb-search');
    const catEl = document.getElementById('gb-category-filter');
    const search = searchEl ? searchEl.value.toLocaleLowerCase('tr-TR') : '';
    const category = catEl ? catEl.value : '';

    window.filteredGroupBuys = (window.groupBuys || []).filter(gb => {
        const haystack = `${gb.title || ''} ${gb.desc || ''} ${gb.category || ''}`.toLocaleLowerCase('tr-TR');
        const matchesSearch = !search || haystack.includes(search);
        const matchesCat = !category || gb.category === category;
        const matchesStatus = !window.gbOnlyOpen || (gb.status || 'Açık') !== 'Kapandı';
        return matchesSearch && matchesCat && matchesStatus;
    });

    window.renderGroupBuys();
};

window.toggleGroupBuyOpenOnly = function () {
    window.gbOnlyOpen = !window.gbOnlyOpen;
    const btn = document.getElementById('gb-open-toggle');
    if (btn) {
        btn.className = window.gbOnlyOpen
            ? "bg-lux-gold text-lux-dark font-bold px-3 py-2 rounded-xl text-xs transition whitespace-nowrap"
            : "bg-lux-bg text-gray-600 font-semibold px-3 py-2 rounded-xl text-xs transition whitespace-nowrap border border-gray-200";
        btn.innerHTML = window.gbOnlyOpen
            ? '<i class="fa-solid fa-toggle-on mr-1"></i> Sadece Aktif Kampanyalar'
            : '<i class="fa-solid fa-toggle-off mr-1"></i> Kapananlar Dahil';
    }
    window.executeGroupBuyFilters();
};

window.renderGroupBuys = function () {
    const grid = document.getElementById('groupbuys-grid');
    if (!grid) return;

    const items = window.filteredGroupBuys || [];
    const countEl = document.getElementById('gb-total-count');
    if (countEl) {
        const active = (window.groupBuys || []).filter(g => (g.status || 'Açık') !== 'Kapandı').length;
        countEl.innerText = `${items.length} kampanya listelendi · ${active} aktif toplu alım`;
    }

    grid.innerHTML = '';

    if (items.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-center py-12 bg-white rounded-2xl border border-dashed border-lux-olive/40 text-gray-500 text-xs">
            <i class="fa-solid fa-people-group text-2xl text-lux-sage block mb-2"></i>
            <b class="text-lux-dark block mb-1">${window.orontesT('gb.empty', 'Şu anda aktif toplu alım kampanyası yok.')}</b>
            Küçük alıcılar birleşip toptan fiyat yakalayabilir — ilk kampanyayı siz başlatın.
            <button onclick="window.openGroupBuyForm()" class="block mx-auto mt-3 bg-lux-dark text-white font-bold px-4 py-2 rounded-xl text-xs hover:bg-lux-olive transition">
                <i class="fa-solid fa-plus mr-1"></i> ${window.orontesT('gb.create', 'Toplu Alım Başlat')}
            </button>
        </div>`;
        return;
    }

    items.forEach(gb => {
        const p = window.getGroupBuyProgress(gb);
        const isClosed = (gb.status || 'Açık') === 'Kapandı';
        const reached = p.percent >= 100;
        const emoji = categoryEmojis[gb.category] || '📦';
        const joined = window.currentUser && gb.participants && gb.participants[window.currentUser.uid];

        const card = document.createElement('div');
        card.className = `bg-white rounded-2xl border ${isClosed ? 'border-gray-200 opacity-70' : (reached ? 'border-[1.5px] border-emerald-500' : 'border-lux-olive/30')} p-4 flex flex-col justify-between hover:shadow-lg transition-all duration-300`;
        card.innerHTML = `
            <div>
                <div class="flex items-start justify-between gap-2 mb-2">
                    <span class="bg-lux-olive text-white text-[9px] font-extrabold px-2 py-1 rounded-md uppercase tracking-wide whitespace-nowrap">
                        <i class="fa-solid fa-people-group mr-0.5"></i> BİRLİKTE AL
                    </span>
                    <span class="text-[9px] text-gray-400 whitespace-nowrap"><i class="fa-regular fa-clock mr-0.5"></i>${getTimeAgo(gb.date)}</span>
                </div>

                <div class="flex flex-wrap gap-1 mb-2">
                    ${isClosed ? '<span class="bg-gray-500 text-white font-bold text-[9px] px-2 py-0.5 rounded">KAPANDI</span>' : ''}
                    ${reached && !isClosed ? `<span class="bg-emerald-600 text-white font-bold text-[9px] px-2 py-0.5 rounded">🎯 ${window.orontesT('gb.reached', 'HEDEFE ULAŞILDI')}</span>` : ''}
                    ${joined ? `<span class="bg-lux-gold text-lux-dark font-bold text-[9px] px-2 py-0.5 rounded">✓ ${window.orontesT('gb.joined', 'KATILDIN')}</span>` : ''}
                </div>

                <h3 onclick="window.openGroupBuyDetail('${escapeHtml(gb.id)}')" class="font-bold text-lux-dark text-xs hover:text-lux-olive cursor-pointer line-clamp-2 mb-2">
                    ${emoji} ${escapeHtml(gb.title || 'Toplu alım')}
                </h3>

                <div class="mb-2">
                    <div class="flex justify-between text-[10px] font-semibold mb-1">
                        <span class="text-lux-olive">${window.orontesT('gb.collected', 'Toplanan')}: ${p.collected} ${escapeHtml(gb.unit || '')}</span>
                        <span class="text-gray-500">${window.orontesT('gb.target', 'Hedef')}: ${p.target} ${escapeHtml(gb.unit || '')}</span>
                    </div>
                    <div class="w-full h-2.5 bg-lux-bg rounded-full overflow-hidden border border-gray-200">
                        <div class="h-full ${reached ? 'bg-emerald-500' : 'bg-lux-gold'} transition-all" style="width:${p.percent}%"></div>
                    </div>
                    <div class="flex justify-between text-[9px] text-gray-400 mt-1">
                        <span>%${p.percent}</span>
                        <span><i class="fa-solid fa-users mr-0.5"></i>${p.count} ${window.orontesT('gb.participants', 'katılımcı')}</span>
                    </div>
                </div>

                <div class="text-[10px] text-gray-500 space-y-0.5">
                    ${gb.targetPrice ? `<p><i class="fa-solid fa-tag text-lux-gold w-3"></i> Hedef fiyat: <b class="text-lux-dark">${escapeHtml(String(gb.targetPrice))} TL</b></p>` : ''}
                    ${gb.deadline ? `<p><i class="fa-solid fa-calendar-day text-lux-gold w-3"></i> Son katılım: ${escapeHtml(gb.deadline)}</p>` : ''}
                    <p><i class="fa-solid fa-location-dot text-lux-gold w-3"></i> ${escapeHtml(Array.isArray(gb.districts) && gb.districts.length ? gb.districts.join(' · ') : 'Tüm Hatay')}</p>
                </div>
            </div>

            <div class="border-t border-gray-100 mt-3 pt-2.5 flex items-center justify-between gap-2">
                <span class="text-[9px] text-gray-400">${escapeHtml(gb.creatorName || '')}</span>
                <button onclick="window.openGroupBuyDetail('${escapeHtml(gb.id)}')" class="text-[11px] ${isClosed ? 'bg-lux-bg text-gray-500' : 'bg-lux-olive text-white hover:bg-lux-dark'} font-bold px-2.5 py-1.5 rounded-lg transition whitespace-nowrap">
                    ${isClosed || joined ? window.orontesT('br.detail', 'Detay') : window.orontesT('gb.join', 'Katıl')}
                </button>
            </div>
        `;
        window.makeCardClickable(card, () => window.openGroupBuyDetail(gb.id));
        grid.appendChild(card);
    });
};

window.renderGbDistrictChips = function () {
    const box = document.getElementById('gb-district-chips');
    if (!box) return;
    box.innerHTML = '';

    const makeChip = (label) => {
        const chip = document.createElement('span');
        const isSelected = window.gbDistrictSelection.has(label);
        chip.innerText = label;
        chip.className = `cursor-pointer text-[10px] px-2 py-1 rounded-full border transition-all ${isSelected ? 'bg-lux-dark text-lux-gold border-lux-gold font-bold' : 'bg-white hover:bg-lux-bg text-lux-dark border-gray-300 font-medium'}`;
        chip.onclick = () => {
            if (label === 'Tüm Hatay') {
                window.gbDistrictSelection.clear();
                window.gbDistrictSelection.add('Tüm Hatay');
            } else {
                window.gbDistrictSelection.delete('Tüm Hatay');
                if (window.gbDistrictSelection.has(label)) window.gbDistrictSelection.delete(label);
                else window.gbDistrictSelection.add(label);
                if (window.gbDistrictSelection.size === 0) window.gbDistrictSelection.add('Tüm Hatay');
            }
            window.renderGbDistrictChips();
        };
        box.appendChild(chip);
    };

    makeChip('Tüm Hatay');
    (window.HATAY_DISTRICT_LIST || []).forEach(d => makeChip(d));
};

window.openGroupBuyForm = function (prefill) {
    if (!window.currentUser) {
        window.showToast("Toplu alım başlatmak için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }

    const form = document.getElementById('groupbuy-form');
    if (form) form.reset();
    document.getElementById('gb-edit-id').value = '';
    document.getElementById('gb-form-title-text').innerText = window.orontesT('gb.create', 'Toplu Alım Başlat');
    document.getElementById('gb-submit-btn').innerText = 'Kampanyayı Başlat';

    window.gbDistrictSelection = new Set(['Tüm Hatay']);
    window.renderGbDistrictChips();

    const nameEl = document.getElementById('gb-name');
    const phoneEl = document.getElementById('gb-phone');
    if (nameEl) nameEl.value = window.userExtraData.username || window.currentUser.displayName || (window.currentUser.email || '').split('@')[0];
    if (phoneEl) phoneEl.value = window.userExtraData.phone || '';

    if (prefill && prefill.category) document.getElementById('gb-category').value = prefill.category;
    if (prefill && prefill.title) document.getElementById('gb-title').value = prefill.title;

    document.getElementById('groupbuy-detail-modal').classList.add('hidden');
    document.getElementById('groupbuy-form-modal').classList.remove('hidden');
};

window.closeGroupBuyForm = function () {
    document.getElementById('groupbuy-form-modal').classList.add('hidden');
};

window.openGroupBuyFormForEdit = function (id) {
    const gb = (window.groupBuys || []).find(g => g.id === id);
    if (!gb || !window.currentUser || gb.creatorUid !== window.currentUser.uid) {
        window.showToast("Bu kampanyayı düzenleme yetkiniz yok.", "error");
        return;
    }

    document.getElementById('gb-edit-id').value = gb.id;
    document.getElementById('gb-form-title-text').innerText = 'Toplu Alımı Düzenle';
    document.getElementById('gb-submit-btn').innerText = 'Değişiklikleri Kaydet';
    document.getElementById('gb-title').value = gb.title || '';
    document.getElementById('gb-category').value = gb.category || '';
    document.getElementById('gb-target-qty').value = gb.targetQty || '';
    document.getElementById('gb-unit').value = gb.unit || '';
    document.getElementById('gb-target-price').value = gb.targetPrice || '';
    document.getElementById('gb-deadline').value = gb.deadline || '';
    document.getElementById('gb-desc').value = gb.desc || '';
    document.getElementById('gb-name').value = gb.creatorName || '';
    document.getElementById('gb-phone').value = gb.phone || '';
    document.getElementById('gb-my-qty').value = (gb.participants && gb.participants[window.currentUser.uid])
        ? gb.participants[window.currentUser.uid].qty : '';

    window.gbDistrictSelection = new Set(Array.isArray(gb.districts) && gb.districts.length ? gb.districts : ['Tüm Hatay']);
    window.renderGbDistrictChips();

    document.getElementById('groupbuy-detail-modal').classList.add('hidden');
    document.getElementById('groupbuy-form-modal').classList.remove('hidden');
};

window.handleGroupBuySubmit = async function (e) {
    e.preventDefault();
    if (!window.currentUser) return;

    const editId = document.getElementById('gb-edit-id').value;
    const title = document.getElementById('gb-title').value.trim();
    const category = document.getElementById('gb-category').value;
    const targetQty = Number(document.getElementById('gb-target-qty').value);
    const myQty = Number(document.getElementById('gb-my-qty').value);
    const name = document.getElementById('gb-name').value.trim();
    const phone = document.getElementById('gb-phone').value.trim();

    if (!title || !category || !targetQty || !name || !phone) {
        window.showToast("Lütfen zorunlu (*) alanları doldurun.", "warning");
        return;
    }
    if (targetQty <= 0) {
        window.showToast("Hedef miktar 0'dan büyük olmalıdır.", "warning");
        return;
    }
    const gbPhoneDigits = phone.replace(/[^0-9]/g, '');
    if (gbPhoneDigits.length < 10 || gbPhoneDigits.length > 12) {
        window.showToast("Lütfen geçerli bir WhatsApp numarası girin (örn: 05XX XXX XX XX).", "warning");
        return;
    }

    const existing = editId ? (window.groupBuys || []).find(g => g.id === editId) : null;
    if (editId && (!existing || existing.creatorUid !== window.currentUser.uid)) {
        window.showToast("Bu kampanyayı düzenleme yetkiniz yok.", "error");
        return;
    }

    const btn = document.getElementById('gb-submit-btn');
    const originalText = btn.innerText;
    btn.disabled = true;
    btn.innerText = "Kaydediliyor...";

    const payload = {
        creatorUid: window.currentUser.uid,
        creatorName: name,
        phone: phone,
        title: title,
        category: category,
        targetQty: targetQty,
        unit: document.getElementById('gb-unit').value.trim() || 'KG',
        targetPrice: Number(document.getElementById('gb-target-price').value) || null,
        deadline: document.getElementById('gb-deadline').value.trim() || null,
        districts: Array.from(window.gbDistrictSelection),
        desc: document.getElementById('gb-desc').value.trim() || null,
        status: existing ? (existing.status || 'Açık') : 'Açık',
        date: existing ? existing.date : Date.now(),
        updatedAt: Date.now()
    };

    try {
        let targetId = editId;
        if (editId) {
            await update(ref(db, 'groupBuys/' + editId), payload);
            window.showToast("Toplu alım kampanyanız güncellendi.", "success");
        } else {
            const newRef = await push(ref(db, 'groupBuys'), payload);
            targetId = newRef.key;
            window.showToast("🤝 Toplu alım kampanyanız başladı! Bağlantıyı paylaşarak katılımcı toplayın.", "success");
        }

        if (myQty > 0 && targetId) {
            await update(ref(db, `groupBuys/${targetId}/participants/${window.currentUser.uid}`), {
                name: name, qty: myQty, joinedAt: Date.now()
            });
        }

        window.closeGroupBuyForm();
        window.goToSection('groupbuys-section');
    } catch (err) {
        window.showToast("Kampanya kaydedilemedi: " + (err && err.message ? err.message : 'Bilinmeyen hata'), "error");
    } finally {
        btn.disabled = false;
        btn.innerText = originalText;
    }
};

window.openGroupBuyDetail = function (id, silentRefresh) {
    const gb = (window.groupBuys || []).find(g => g.id === id);
    if (!gb) return;

    window.activeGroupBuyId = id;
    const p = window.getGroupBuyProgress(gb);
    const isCreator = window.currentUser && gb.creatorUid === window.currentUser.uid;
    const isClosed = (gb.status || 'Açık') === 'Kapandı';
    const myPart = window.currentUser && gb.participants ? gb.participants[window.currentUser.uid] : null;

    document.getElementById('gbd-title').innerText = `${categoryEmojis[gb.category] || '📦'} ${gb.title}`;
    document.getElementById('gbd-category').innerText = gb.category || '-';
    document.getElementById('gbd-time').innerText = getTimeAgo(gb.date);
    document.getElementById('gbd-desc').innerText = gb.desc || 'Ek açıklama girilmedi.';
    document.getElementById('gbd-creator').innerText = gb.creatorName || '-';
    document.getElementById('gbd-deadline').innerText = gb.deadline || 'Belirtilmedi';
    document.getElementById('gbd-target-price').innerText = gb.targetPrice ? `${gb.targetPrice} TL` : 'Üretici teklifine göre';
    document.getElementById('gbd-districts').innerText = Array.isArray(gb.districts) && gb.districts.length ? gb.districts.join(' · ') : 'Tüm Hatay';

    const bar = document.getElementById('gbd-progress-bar');
    bar.style.width = p.percent + '%';
    bar.className = `h-full ${p.percent >= 100 ? 'bg-emerald-500' : 'bg-lux-gold'} transition-all`;
    document.getElementById('gbd-progress-text').innerText = `${p.collected} / ${p.target} ${gb.unit || ''} (%${p.percent}) · ${p.count} katılımcı`;

    document.getElementById('gbd-badges').innerHTML = `
        ${isClosed ? '<span class="bg-gray-500 text-white font-bold text-[9px] px-2 py-0.5 rounded">KAPANDI</span>' : '<span class="bg-emerald-600 text-white font-bold text-[9px] px-2 py-0.5 rounded">AKTİF KAMPANYA</span>'}
        ${p.percent >= 100 ? '<span class="bg-lux-gold text-lux-dark font-bold text-[9px] px-2 py-0.5 rounded">🎯 HEDEFE ULAŞILDI</span>' : ''}
        ${myPart ? '<span class="bg-white/20 text-white font-bold text-[9px] px-2 py-0.5 rounded">✓ KATILDIN</span>' : ''}
    `;

    const listEl = document.getElementById('gbd-participants');
    listEl.innerHTML = '';
    const parts = gb.participants || {};
    if (Object.keys(parts).length === 0) {
        listEl.innerHTML = `<p class="text-[11px] text-gray-400 italic">Henüz katılımcı yok — ilk katılan siz olun!</p>`;
    } else {
        Object.keys(parts).forEach(uid => {
            const part = parts[uid];
            const row = document.createElement('div');
            row.className = "flex justify-between items-center bg-lux-bg/40 p-2 rounded-lg border border-gray-200/60 text-[11px]";
            row.innerHTML = `
                <span class="font-semibold text-lux-dark">${escapeHtml(part.name || 'Katılımcı')}${uid === gb.creatorUid ? ' <span class="text-[9px] bg-lux-gold text-lux-dark px-1 rounded">BAŞLATAN</span>' : ''}</span>
                <span class="text-lux-olive font-bold">${escapeHtml(String(part.qty || 0))} ${escapeHtml(gb.unit || '')}</span>
            `;
            listEl.appendChild(row);
        });
    }

    const joinBox = document.getElementById('gbd-join-box');
    joinBox.classList.toggle('hidden', isClosed);
    document.getElementById('gbd-join-btn').innerText = myPart
        ? 'Katılım Miktarımı Güncelle'
        : window.orontesT('gb.join', 'Kampanyaya Katıl');
    document.getElementById('gbd-leave-btn').classList.toggle('hidden', !myPart);
    if (!silentRefresh) document.getElementById('gbd-join-qty').value = myPart ? myPart.qty : '';
    document.getElementById('gbd-join-unit').innerText = gb.unit || 'KG';

    document.getElementById('gbd-supply-box').classList.toggle('hidden', isClosed || !!isCreator);

    document.getElementById('gbd-owner-actions').classList.toggle('hidden', !isCreator);
    const statusBtn = document.getElementById('gbd-status-btn');
    if (statusBtn) statusBtn.innerHTML = isClosed
        ? '<i class="fa-solid fa-lock-open mr-1"></i> Kampanyayı Yeniden Aç'
        : '<i class="fa-solid fa-lock mr-1"></i> Kampanyayı Kapat';

    document.getElementById('groupbuy-detail-modal').classList.remove('hidden');
};

window.closeGroupBuyDetail = function () {
    document.getElementById('groupbuy-detail-modal').classList.add('hidden');
    window.activeGroupBuyId = null;
};

window.joinGroupBuy = async function () {
    if (!window.currentUser) {
        window.showToast("Katılmak için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }
    const gb = (window.groupBuys || []).find(g => g.id === window.activeGroupBuyId);
    if (!gb) return;

    const qty = Number(document.getElementById('gbd-join-qty').value);
    if (!qty || qty <= 0) {
        window.showToast("Lütfen almak istediğiniz miktarı girin.", "warning");
        return;
    }

    const btn = document.getElementById('gbd-join-btn');
    const originalText = btn.innerText;
    btn.disabled = true;
    btn.innerText = "Kaydediliyor...";

    try {
        await update(ref(db, `groupBuys/${gb.id}/participants/${window.currentUser.uid}`), {
            name: window.userExtraData.username || window.currentUser.displayName || 'Katılımcı',
            qty: qty,
            joinedAt: Date.now()
        });
        window.showToast(`🤝 Kampanyaya ${qty} ${gb.unit || ''} ile katıldınız!`, "success");
    } catch (err) {
        window.showToast("Katılım kaydedilemedi: " + err.message, "error");
    } finally {
        btn.disabled = false;
        btn.innerText = originalText;
    }
};

window.leaveGroupBuy = async function () {
    if (!window.currentUser || !window.activeGroupBuyId) return;
    if (!confirm("Bu toplu alım kampanyasından çıkmak istediğinize emin misiniz?")) return;
    try {
        await remove(ref(db, `groupBuys/${window.activeGroupBuyId}/participants/${window.currentUser.uid}`));
        window.showToast("Kampanyadan çıkarıldınız.", "success");
    } catch (err) {
        window.showToast("İşlem başarısız: " + err.message, "error");
    }
};

window.toggleGroupBuyStatus = async function () {
    const gb = (window.groupBuys || []).find(g => g.id === window.activeGroupBuyId);
    if (!gb || !window.currentUser || gb.creatorUid !== window.currentUser.uid) return;
    const newStatus = (gb.status || 'Açık') === 'Açık' ? 'Kapandı' : 'Açık';
    try {
        await update(ref(db, 'groupBuys/' + gb.id), { status: newStatus, updatedAt: Date.now() });
        window.showToast(`Kampanya durumu "${newStatus}" olarak güncellendi.`, "success");
    } catch (err) {
        window.showToast("Durum güncellenemedi: " + err.message, "error");
    }
};

window.deleteGroupBuy = async function (id) {
    const targetId = id || window.activeGroupBuyId;
    const gb = (window.groupBuys || []).find(g => g.id === targetId);
    if (!gb || !window.currentUser || gb.creatorUid !== window.currentUser.uid) {
        window.showToast("Bu kampanyayı silme yetkiniz yok.", "error");
        return;
    }
    if (!confirm("Bu toplu alım kampanyasını silmek istediğinize emin misiniz?")) return;
    try {
        await remove(ref(db, 'groupBuys/' + targetId));
        window.showToast("Toplu alım kampanyası silindi.", "success");
        window.closeGroupBuyDetail();
    } catch (err) {
        window.showToast("Silinemedi: " + err.message, "error");
    }
};

window.submitGroupSupplyOffer = async function () {
    if (!window.currentUser) {
        window.showToast("Teklif göndermek için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }
    const gb = (window.groupBuys || []).find(g => g.id === window.activeGroupBuyId);
    if (!gb) return;
    if (gb.creatorUid === window.currentUser.uid) {
        window.showToast("Kendi kampanyanıza teklif gönderemezsiniz.", "error");
        return;
    }

    const price = document.getElementById('gbd-supply-price').value;
    const note = document.getElementById('gbd-supply-note').value;
    if (!price) {
        window.showToast("Lütfen birim fiyatınızı girin.", "warning");
        return;
    }

    const btn = document.getElementById('gbd-supply-btn');
    btn.disabled = true;
    btn.innerText = "Gönderiliyor...";

    try {
        const p = window.getGroupBuyProgress(gb);
        await push(ref(db, 'offers'), {
            offerKind: 'group',
            requestId: gb.id,
            listingId: gb.id,
            listingTitle: gb.title,
            sellerUid: gb.creatorUid,
            buyerUid: window.currentUser.uid,
            buyerName: window.userExtraData.username || window.currentUser.displayName || window.currentUser.email,
            buyerPhone: window.userExtraData.phone || 'Belirtilmedi',
            offeredPrice: price,
            note: note
                ? `[TOPLU ALIM TEKLİFİ · ${p.collected} ${gb.unit || ''}] ${note}`
                : `[TOPLU ALIM TEKLİFİ] Toplam ${p.collected} ${gb.unit || ''} için birim fiyat teklifi`,
            status: 'Beklemede',
            date: Date.now()
        });
        window.showToast("Toplu alım teklifiniz kampanya sahibine iletildi!", "success");
        document.getElementById('gbd-supply-price').value = '';
        document.getElementById('gbd-supply-note').value = '';
    } catch (err) {
        window.showToast("Teklif iletilemedi: " + err.message, "error");
    } finally {
        btn.disabled = false;
        btn.innerText = window.orontesT('br.supplySend', 'Tedarik Teklifi Gönder');
    }
};

window.shareGroupBuy = function () {
    const gb = (window.groupBuys || []).find(g => g.id === window.activeGroupBuyId);
    if (!gb) return;
    const p = window.getGroupBuyProgress(gb);
    const url = window.getGroupBuyShareUrl(gb.id);
    const text = `🤝 BİRLİKTE ALALIM — ${gb.title}\n🎯 Hedef: ${p.target} ${gb.unit || ''} · Toplanan: ${p.collected} ${gb.unit || ''} (%${p.percent})\n\nKatılmak için: ${url}`;
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
};

/* Hesabım > Alım Taleplerim sekmesinde toplu alımlarım */
window.loadMyGroupBuys = function () {
    const container = document.getElementById('tab-content-buyrequests');
    if (!container || !window.currentUser) return;

    const mine = (window.groupBuys || []).filter(g => g.creatorUid === window.currentUser.uid);
    const joined = (window.groupBuys || []).filter(g =>
        g.creatorUid !== window.currentUser.uid && g.participants && g.participants[window.currentUser.uid]);

    const divider = document.createElement('div');
    divider.className = "pt-3 mt-3 border-t border-gray-200";
    divider.innerHTML = `
        <span class="text-[11px] font-bold text-lux-dark block mb-2"><i class="fa-solid fa-people-group text-lux-olive mr-1"></i> Toplu Alım Kampanyalarım</span>
        <button onclick="closeAccountModal(); window.openGroupBuyForm();" class="w-full bg-lux-olive text-white font-bold py-2 rounded-xl text-xs hover:bg-lux-dark transition mb-2">
            <i class="fa-solid fa-plus mr-1"></i> Yeni Toplu Alım Başlat
        </button>
    `;
    container.appendChild(divider);

    const all = [...mine, ...joined];
    if (all.length === 0) {
        const empty = document.createElement('p');
        empty.className = "text-xs text-gray-400 italic";
        empty.innerText = "Henüz başlattığınız veya katıldığınız bir toplu alım yok.";
        container.appendChild(empty);
        return;
    }

    all.forEach(gb => {
        const p = window.getGroupBuyProgress(gb);
        const isMine = gb.creatorUid === window.currentUser.uid;
        const row = document.createElement('div');
        row.className = "flex justify-between items-center bg-lux-bg/40 p-2.5 rounded-xl border border-gray-200/60 text-xs mb-2";
        row.innerHTML = `
            <div class="min-w-0 pr-2">
                <span class="font-bold text-lux-dark block line-clamp-1">${categoryEmojis[gb.category] || '📦'} ${escapeHtml(gb.title)}</span>
                <span class="text-[10px] text-gray-500">${p.collected}/${p.target} ${escapeHtml(gb.unit || '')} · %${p.percent} · ${p.count} katılımcı</span>
                <span class="text-[9px] font-bold ${isMine ? 'text-lux-olive' : 'text-gray-500'} block">${isMine ? 'BAŞLATAN BENİM' : 'KATILDIM'}</span>
            </div>
            <div class="flex space-x-1 shrink-0">
                <button onclick="closeAccountModal(); window.openGroupBuyDetail('${escapeHtml(gb.id)}')" class="bg-lux-dark text-white text-[10px] px-2 py-1 rounded">İncele</button>
                ${isMine ? `<button onclick="closeAccountModal(); window.openGroupBuyFormForEdit('${escapeHtml(gb.id)}')" class="bg-amber-100 text-amber-800 text-[10px] px-2 py-1 rounded"><i class="fa-solid fa-pen"></i></button>
                <button onclick="window.deleteGroupBuy('${escapeHtml(gb.id)}')" class="bg-red-100 text-red-600 text-[10px] px-2 py-1 rounded"><i class="fa-solid fa-trash-can"></i></button>` : ''}
            </div>
        `;
        container.appendChild(row);
    });
};

/* =========================================================================================
   MODÜL 3 — BAŞLATMA
   ========================================================================================= */

window.startGroupBuysListener();
window.renderGbDistrictChips();

function orontesModule3Init() {
    window.applyLanguage(window.currentLang);
    window.restoreCollapseState('harvest-body', 'harvest-collapse-btn', 'orontes_harvest_open', true);
    window.restoreCollapseState('groupbuys-body', 'gb-collapse-btn', 'orontes_gb_open', true);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', orontesModule3Init);
} else {
    orontesModule3Init();
}

setTimeout(() => {
    window.handleDeepLink();
    window.refreshHarvestAlertBadge();
}, 1800);

/* =========================================================================================
   ORONTES — MODÜL 4: KAPSAMLI ARAPÇA ÇEVİRİ MOTORU
   Anahtar yerine DOĞRUDAN TÜRKÇE İFADE eşlemesi kullanır; böylece hem statik HTML
   hem de JavaScript ile sonradan basılan içerik (kartlar, modallar, listeler)
   otomatik olarak çevrilir. Türkçe'ye dönüşte orijinal metin geri yüklenir.
   ========================================================================================= */

/* ---- 1) BİREBİR EŞLEŞEN İFADELER ---- */
window.I18N_TR2AR = {
    /* Başlık / duyuru */
    "ORONTES | Hatay Yerel Pazaryeri & Hizmet Ağı": "أورونتس | سوق هاتاي المحلي وشبكة الخدمات",
    "🚀 ORONTES PAZARYERİ LANSMANINA ÖZEL:": "🚀 بمناسبة إطلاق سوق أورونتس:",

    /* Üst menü */
    "Filtre": "تصفية",
    "İlan Ver": "أضف إعلاناً",
    "Giriş Yap": "تسجيل الدخول",
    "Kayıt Ol": "إنشاء حساب",
    "Çıkış Yap": "تسجيل الخروج",
    "Hesabım": "حسابي",
    "Gelen Kutusu & Bildirimler": "صندوق الوارد والإشعارات",
    "Türkçe": "التركية",

    /* Filtre çubuğu */
    "Tüm Kategoriler": "كل الفئات",
    "Tüm Hatay (İlçeler)": "كل هاتاي (الأقضية)",
    "En Yeniler": "الأحدث",
    "En Eskiler": "الأقدم",
    "Fiyat: Artan": "السعر: تصاعدي",
    "Fiyat: Azalan": "السعر: تنازلي",
    "Fiyat (TL):": "السعر (ليرة):",
    "Min TL": "الأدنى",
    "Maks TL": "الأعلى",
    "Filtreleri Sıfırla": "إعادة ضبط الفلاتر",
    "Yakınımdaki İlanlar": "الإعلانات القريبة مني",
    "Haritadan İlçe Seç": "اختر القضاء من الخريطة",
    "Harita Üzerinde İlanları Gör": "عرض الإعلانات على الخريطة",
    "Daire büyüklüğü ilçedeki ilan sayısını gösterir · Balona tıklayıp filtreleyin": "حجم الدائرة يدل على عدد الإعلانات في القضاء · اضغط على الفقاعة للتصفية",
    "(Yükleniyor...)": "(جارٍ التحميل...)",
    "Yükleniyor...": "جارٍ التحميل...",

    /* İlçeler */
    "Altınözü": "ألتين أوزو",
    "Antakya": "أنطاكيا",
    "Arsuz": "أرسوز",
    "Belen": "بيلان",
    "Defne": "دفنة",
    "Dörtyol": "دورتيول",
    "Erzin": "أرزين",
    "Hassa": "حاصا",
    "İskenderun": "الإسكندرونة",
    "Kırıkhan": "كريكخان",
    "Kumlu": "كوملو",
    "Payas": "بياس",
    "Reyhanlı": "الريحانية",
    "Samandağ": "السويدية",
    "Yayladağı": "يايلاداغ",
    "⚠️ Hatay Dışı": "⚠️ خارج هاتاي",
    "Tüm Hatay": "كل هاتاي",

    /* Kategoriler */
    "🫒 Zeytin & Yağ": "🫒 زيتون وزيت",
    "🍊 Narenciye": "🍊 حمضيات",
    "🌶️ Salça & Sos": "🌶️ معجون وصلصات",
    "🌾 Bakliyat & Hububat": "🌾 بقوليات وحبوب",
    "🥬 Sebze & Sera": "🥬 خضار وبيوت محمية",
    "🐄 Hayvan & Süt": "🐄 مواشٍ وحليب",
    "🌱 Fide & Tohum": "🌱 شتلات وبذور",
    "🎨 El Sanatları": "🎨 حرف يدوية",
    "🧶 Giyim & Aksesuar": "🧶 ملابس وإكسسوارات",
    "🍯 Ev Yapımı Ürünler": "🍯 منتجات منزلية",
    "🛠️ Tadilat & Tamirat": "🛠️ ترميم وصيانة",
    "📚 Özel Ders": "📚 دروس خصوصية",
    "🧹 Temizlik": "🧹 تنظيف",
    "🧑‍🌾 Tarım İşçiliği": "🧑‍🌾 عمالة زراعية",
    "🚛 Nakliye & Lojistik": "🚛 نقل ولوجستيات",
    "📦 Diğer": "📦 أخرى",
    "Tarım & Yöresel": "الزراعة والمنتجات المحلية",
    "El Sanatları & Girişim": "الحرف اليدوية وريادة الأعمال",
    "Hizmet & İşçilik": "الخدمات والعمالة",

    /* Vitrin */
    "Vitrin İlanları": "إعلانات المعرض",
    "İncele": "عرض التفاصيل",
    "Teklif Al": "اطلب عرض سعر",
    "Teklif Al / İncele": "اطلب عرضاً / التفاصيل",
    "ACİL": "عاجل",
    "🛠️ HİZMET": "🛠️ خدمة",
    "🎨 EL YAPIMI": "🎨 صناعة يدوية",
    "SİPARİŞ ÜZERİNE": "حسب الطلب",
    "🌱 ÖN SİPARİŞ": "🌱 حجز مسبق",
    "🏢 TOPTANCI": "🏢 تاجر جملة",
    "⚠️ HATAY DIŞI": "⚠️ خارج هاتاي",
    "🎥 ÜRETİCİ HİKAYESİ": "🎥 قصة المنتِج",
    "🔁 DÜZENLİ SİPARİŞ": "🔁 طلب دوري",
    "Fiyat": "السعر",

    /* İlan detayı */
    "Açıklama": "الوصف",
    "Konum": "الموقع",
    "📍 Konum": "📍 الموقع",
    "İlan Sahibi": "صاحب الإعلان",
    "İletişim": "تواصل",
    "Paylaş": "مشاركة",
    "Düzenle": "تعديل",
    "Sil": "حذف",
    "Şikayet Et": "إبلاغ",
    "Sorun Bildir": "الإبلاغ عن مشكلة",
    "Paylaşım Kartı & QR Kod": "بطاقة المشاركة ورمز QR",
    "Ücretsiz Keşif / Teklif": "معاينة مجانية / عرض سعر",
    "Kategori": "الفئة",
    "Zaman": "الوقت",
    "İsim": "الاسم",
    "Satıcı": "البائع",
    "Birim": "الوحدة",
    "İlan Başlığı": "عنوان الإعلان",
    "İlan açıklaması...": "وصف الإعلان...",
    "Üyelik bilgisi yükleniyor...": "جارٍ تحميل بيانات العضوية...",
    "Satıcı / Hizmet Veren Profili": "ملف البائع / مقدّم الخدمة",
    "Bu profili değerlendirin:": "قيّم هذا الملف:",
    "Fiyat Teklifi / İletişim Talebi Gönder": "أرسل عرض سعر / طلب تواصل",
    "Bütçe / Teklif (TL)": "الميزانية / العرض (ليرة)",
    "Not (Zaman, Detay vs.)": "ملاحظة (الوقت، التفاصيل...)",
    "Talebi İlet": "إرسال الطلب",
    "Bu ilan Hatay dışında bulunuyor.": "هذا الإعلان يقع خارج هاتاي.",
    "Bu ilan kişiye/siparişe özel üretilebilmektedir (Özelleştirilebilir).": "يمكن إنتاج هذا المنتج حسب الطلب (قابل للتخصيص).",
    "Ön Sipariş / Hasat Tarihi:": "الحجز المسبق / تاريخ الحصاد:",
    "Toptancı ilanı — Minimum sipariş:": "إعلان جملة — الحد الأدنى للطلب:",
    "Üreticinin Hikayesi": "قصة المنتِج",
    "Düzenli Sipariş / Abonelik Talebi": "طلب دوري / اشتراك",
    "Bu satıcı düzenli sipariş kabul ediyor.": "هذا البائع يقبل الطلبات الدورية.",
    "Düzenli Sipariş Talebi Gönder": "أرسل طلب الاشتراك",
    "Başlangıç (Örn: Ekim başı)": "البداية (مثال: أوائل أكتوبر)",
    "Not (teslimat, ambalaj...)": "ملاحظة (التسليم، التغليف...)",
    "Miktar": "الكمية",
    "KG": "كغ",

    /* Abonelik periyotları */
    "🔁 Her hafta": "🔁 كل أسبوع",
    "🔁 15 günde bir": "🔁 كل أسبوعين",
    "🔁 Her ay": "🔁 كل شهر",
    "🔁 3 ayda bir": "🔁 كل 3 أشهر",
    "🔁 Her sezon": "🔁 كل موسم",
    "Alım Periyodu": "دورية الشراء",

    /* Alım talepleri */
    "Alım Talepleri — \"Ne Arıyorsun?\"": "طلبات الشراء — \"ماذا تبحث؟\"",
    "Alım Talebi Oluştur": "أنشئ طلب شراء",
    "Alım Talebi Oluştur (Ne Arıyorsun?)": "أنشئ طلب شراء (ماذا تبحث؟)",
    "Alım Talebini Düzenle": "تعديل طلب الشراء",
    "Alım Talebi Başlığı": "عنوان طلب الشراء",
    "Alım Talebi": "طلب شراء",
    "Sadece Açık Talepler": "الطلبات المفتوحة فقط",
    "Kapananlar Dahil": "مع الطلبات المغلقة",
    "Önce Acil Talepler": "العاجل أولاً",
    "Bütçe: Azalan": "الميزانية: تنازلي",
    "Bütçe: Artan": "الميزانية: تصاعدي",
    "Toptancı, hal esnafı, restoran, otel, market ve ihracatçılar aradıkları ürünü buraya yazar; üreticiler doğrudan teklif verir.": "تجار الجملة وأصحاب المطاعم والفنادق والأسواق والمصدّرون يكتبون ما يبحثون عنه هنا؛ والمنتجون يرسلون عروضهم مباشرة.",
    "Ürünü tek tek aramak yerine teklif toplayın.": "بدل البحث عن كل منتج على حدة، اجمع العروض.",
    "Detay": "التفاصيل",
    "Teklif Ver": "قدّم عرضاً",
    "Teklif Bekliyor": "بانتظار عرض",
    "AÇIK TALEP": "طلب مفتوح",
    "KAPANDI": "مغلق",
    "🔥 ACİL": "🔥 عاجل",
    "🔁 DÜZENLİ ALIM": "🔁 شراء دوري",
    "Talep Sahibi": "صاحب الطلب",
    "Alıcıya Yaz": "راسل المشتري",
    "Aranan İlçeler": "الأقضية المطلوبة",
    "Teslim / Termin": "التسليم / الموعد",
    "Hedef Fiyat / Bütçe": "السعر المستهدف / الميزانية",
    "Aranan Miktar": "الكمية المطلوبة",
    "Talep Detayı": "تفاصيل الطلب",
    "Vitrindeki Uygun İlanlar": "الإعلانات المناسبة في المعرض",
    "Ürünüm Var — Tedarik Teklifi Gönder": "لديّ المنتج — أرسل عرض توريد",
    "Tedarik Teklifimi Gönder": "إرسال عرض التوريد",
    "Tedarik Teklifi Gönder": "إرسال عرض التوريد",
    "Birim fiyatım (TL)": "سعري للوحدة (ليرة)",
    "Not (Miktar, kalite, teslim zamanı)": "ملاحظة (الكمية، الجودة، موعد التسليم)",
    "Bu alım talebi kapatılmıştır; yeni teklif kabul edilmiyor.": "أُغلق هذا الطلب؛ لا تُقبل عروض جديدة.",
    "Teklifiniz alıcının gelen kutusuna düşer; onaylanırsa WhatsApp üzerinden doğrudan iletişime geçilir.": "يصل عرضك إلى صندوق وارد المشتري؛ وعند الموافقة يتم التواصل مباشرة عبر واتساب.",
    "Talebi Yayınla": "انشر الطلب",
    "Talebi Kapat": "إغلاق الطلب",
    "Talebi Yeniden Aç": "إعادة فتح الطلب",
    "Bu Talep Size Ait": "هذا الطلب يخصك",
    "Gelen Teklifler": "العروض الواردة",
    "Aradığınız ürünü, miktarı ve ilçeleri yazın. Talebiniz vitrinde yayınlanır,": "اكتب المنتج والكمية والأقضية التي تبحث فيها. سيُنشر طلبك في المعرض،",
    "üreticiler size doğrudan tedarik teklifi": "والمنتجون سيرسلون لك عروض توريد مباشرة",
    "gönderir. Komisyon alınmaz.": ". بدون أي عمولة.",
    "📍 Ürünü Hangi İlçelerden Arıyorsunuz?": "📍 من أي الأقضية تبحث عن المنتج؟",
    "Birden fazla ilçe seçebilirsiniz. Farketmiyorsa \"Tüm Hatay\" seçili kalsın.": "يمكنك اختيار أكثر من قضاء. إن لم يكن مهماً، اترك \"كل هاتاي\" محدداً.",
    "Aradığınız kalite, ambalaj, kalibre, nakliye şartları, ödeme şekli...": "الجودة والتغليف والحجم وشروط النقل وطريقة الدفع...",
    "🔁 Düzenli / Sürekli Alım Yapacağım": "🔁 سأشتري بشكل دوري / مستمر",
    "🔥 Acil Talep Rozeti": "🔥 شارة طلب عاجل",
    "Talep Başlığı (Örn: Haftalık 5 ton W. Murcott mandalina aranıyor)*": "عنوان الطلب (مثال: مطلوب 5 أطنان يوسفي W. Murcott أسبوعياً)*",
    "Miktar (Örn: 5)*": "الكمية (مثال: 5)*",
    "Birim (Ton/KG/Adet)": "الوحدة (طن/كغ/قطعة)",
    "Hedef Fiyat (TL)": "السعر المستهدف (ليرة)",
    "Teslim / Termin (Örn: Ekim ayı, Her hafta Pazartesi, 15 gün içinde)": "التسليم / الموعد (مثال: شهر أكتوبر، كل اثنين، خلال 15 يوماً)",
    "Aranan Kategori*": "الفئة المطلوبة*",

    /* Alıcı tipleri */
    "🏢 Toptancı / Hal Esnafı": "🏢 تاجر جملة / سوق الهال",
    "🍽️ Restoran & Otel": "🍽️ مطعم وفندق",
    "🛒 Market / Zincir Market": "🛒 سوبرماركت / سلسلة أسواق",
    "🚢 İhracatçı": "🚢 مصدّر",
    "🏭 Fabrika / İşleme Tesisi": "🏭 مصنع / منشأة تصنيع",
    "🤝 Kooperatif / Birlik": "🤝 تعاونية / اتحاد",
    "📦 E-Ticaret Satıcısı": "📦 بائع تجارة إلكترونية",
    "👤 Bireysel Alıcı": "👤 مشترٍ فردي",

    /* Hasat takvimi */
    "Hatay Hasat & Sezon Takvimi": "روزنامة الحصاد والمواسم في هاتاي",
    "Bu Aya Dön": "العودة لهذا الشهر",
    "Gizle": "إخفاء",
    "Göster": "إظهار",
    "Tüm Yıl": "كل السنة",
    "Rekolte zirvesi": "ذروة الموسم",
    "Hasat / tedarik var": "يوجد حصاد / توريد",
    "Sezon dışı": "خارج الموسم",
    "REKOLTE ZİRVESİ": "ذروة الموسم",
    "İlanları Gör": "عرض الإعلانات",
    "Alım Talebi Aç": "أنشئ طلب شراء",
    "Bana Haber Ver": "أعلمني",
    "Bildirim Açık": "التنبيه مفعّل",
    "Bu ürün hasat sezonuna girince gelen kutunuzdan haber verelim": "سنعلمك في صندوق الوارد عند دخول هذا المنتج موسم الحصاد",
    "Hangi ürün, hangi ilçede, hangi ayda hasat ediliyor? Rekolte dönemlerini görün, hasattan": "أي منتج يُحصد في أي قضاء وفي أي شهر؟ تعرّف على مواسم الإنتاج،",
    "önce": "وتواصل قبل الحصاد",
    "üreticiyle ön bağlantı kurun.": "مع المنتجين مسبقاً.",
    "Takvim bölgesel ortalama hasat dönemlerini gösterir; iklim koşulları ve çeşide göre 2–3 hafta kayma yaşanabilir. Kesin rekolte tarihi için üreticiyle görüşün.": "تعرض الروزنامة متوسط مواسم الحصاد في المنطقة؛ وقد تتغير بمقدار 2–3 أسابيع حسب المناخ والصنف. للتاريخ الدقيق تواصل مع المنتج.",

    /* Aylar */
    "Ocak": "يناير", "Şubat": "فبراير", "Mart": "مارس", "Nisan": "أبريل",
    "Mayıs": "مايو", "Haziran": "يونيو", "Temmuz": "يوليو", "Ağustos": "أغسطس",
    "Eylül": "سبتمبر", "Ekim": "أكتوبر", "Kasım": "نوفمبر", "Aralık": "ديسمبر",

    /* Birlikte Al */
    "Birlikte Al — Toplu Alım Kampanyaları": "الشراء الجماعي — حملات الشراء",
    "Birlikte Al": "الشراء الجماعي",
    "BİRLİKTE AL": "شراء جماعي",
    "Toplu Alım Başlat": "ابدأ شراءً جماعياً",
    "Toplu Alımı Düzenle": "تعديل الشراء الجماعي",
    "Kampanyayı Başlat": "ابدأ الحملة",
    "Kampanya Başlığı": "عنوان الحملة",
    "Kampanyaya Katıl": "انضم إلى الحملة",
    "Katılım Miktarımı Güncelle": "تحديث كميتي",
    "Kampanyadan çık": "إلغاء مشاركتي",
    "Katıl": "انضم",
    "Katılımcılar": "المشاركون",
    "AKTİF KAMPANYA": "حملة نشطة",
    "🎯 HEDEFE ULAŞILDI": "🎯 تم بلوغ الهدف",
    "✓ KATILDIN": "✓ أنت مشارك",
    "BAŞLATAN": "المنشئ",
    "Başlatan": "المنشئ",
    "Bölge": "المنطقة",
    "Son Katılım": "آخر موعد للمشاركة",
    "Hedef Fiyat": "السعر المستهدف",
    "Kampanya Detayı": "تفاصيل الحملة",
    "Üreticiyim — Bu Gruba Teklif Vereyim": "أنا منتج — أريد تقديم عرض لهذه المجموعة",
    "Bu Kampanya Size Ait": "هذه الحملة تخصك",
    "Kampanyayı Kapat": "إغلاق الحملة",
    "Kampanyayı Yeniden Aç": "إعادة فتح الحملة",
    "Henüz katılımcı yok — ilk katılan siz olun!": "لا يوجد مشاركون بعد — كن أول المنضمين!",
    "Birden fazla küçük alıcı aynı üründe birleşsin, toptan fiyatı yakalasın. Miktarınızı yazıp kampanyaya katılın ya da kendi kampanyanızı başlatın.": "ليجتمع عدة مشترين صغار على منتج واحد للوصول إلى سعر الجملة. اكتب كميتك وانضم أو ابدأ حملتك الخاصة.",
    "Sadece Aktif Kampanyalar": "الحملات النشطة فقط",
    "Kampanya ara: zeytinyağı, bal, salça...": "ابحث في الحملات: زيت زيتون، عسل، معجون...",
    "Toplu alımda ödeme ve teslimat kampanyayı başlatan kişi ile üretici arasında yapılır. ORONTES yalnızca tarafları buluşturur, ödeme aracılığı yapmaz.": "في الشراء الجماعي يتم الدفع والتسليم بين منشئ الحملة والمنتج. أورونتس يجمع الأطراف فقط ولا يتوسط في الدفع.",
    "Tek başınıza 1 ton alamıyorsanız, aynı ürünü isteyen komşularınızla birleşin. Hedef miktara ulaşınca üreticiden": "إن كنت لا تستطيع شراء طن بمفردك، اتحد مع جيرانك الراغبين بالمنتج نفسه. وعند بلوغ الكمية المستهدفة تحصلون من المنتج على",
    "toptan fiyat": "سعر الجملة",
    "alırsınız.": ".",
    "Ben ne kadar alacağım?": "كم سأشتري أنا؟",
    "Kampanyayı başlatan olarak ilk katılımcı sizsiniz.": "بصفتك منشئ الحملة فأنت أول المشاركين.",
    "Kampanya Başlığı (Örn: Altınözü zeytinyağı — 1 ton birlikte alım)*": "عنوان الحملة (مثال: زيت زيتون ألتين أوزو — شراء جماعي 1 طن)*",
    "Hedef miktar*": "الكمية المستهدفة*",
    "Birim (KG/Litre)": "الوحدة (كغ/لتر)",
    "Hedef fiyat (TL)": "السعر المستهدف (ليرة)",
    "Örn: 20": "مثال: 20",
    "Son katılım tarihi (Örn: 15 Kasım'a kadar)": "آخر موعد للمشاركة (مثال: حتى 15 نوفمبر)",
    "📍 Teslim / Ürün Bölgesi": "📍 منطقة التسليم / المنتج",
    "Kalite, ambalaj, teslim yeri, ödeme şekli...": "الجودة، التغليف، مكان التسليم، طريقة الدفع...",
    "Alacağım miktar": "الكمية التي سأشتريها",
    "Not (teslim, kalite...)": "ملاحظة (التسليم، الجودة...)",
    "Kampanyayı WhatsApp'ta Paylaş — Katılımcı Topla": "شارك الحملة على واتساب — اجمع مشاركين",

    /* Değerlendirme & şikayet */
    "Değerlendir": "قيّم",
    "Değerlendirilen:": "المُقيَّم:",
    "Alıcıyı Değerlendir": "قيّم المشتري",
    "Satıcıyı Değerlendir": "قيّم البائع",
    "Alıcıyı Değerlendir ": "قيّم المشتري",
    "Değerlendirmeyi Gönder": "أرسل التقييم",
    "Deneyiminizi kısaca yazın (isteğe bağlı)...": "اكتب تجربتك باختصار (اختياري)...",
    "Karşılıklı puanlama: hem alıcı hem satıcı birbirini değerlendirir.": "تقييم متبادل: كل من المشتري والبائع يقيّم الآخر.",
    "gerçekleşmiş bir işleme": "على عملية تمت فعلياً",
    "Sorun Bildir / Anlaşmazlık": "الإبلاغ عن مشكلة / نزاع",
    "İlgili işlem:": "العملية المعنية:",
    "Sorun Türü Seçin*": "اختر نوع المشكلة*",
    "Ürün / hizmet teslim edilmedi": "لم يتم تسليم المنتج / الخدمة",
    "Kalite anlaşmaya uymuyor": "الجودة لا تطابق الاتفاق",
    "Ödeme yapılmadı": "لم يتم الدفع",
    "Fiyat sonradan değiştirildi": "تم تغيير السعر لاحقاً",
    "Karşı taraf iletişimi kesti": "الطرف الآخر قطع التواصل",
    "Miktar / tartı eksik": "نقص في الكمية / الوزن",
    "Diğer": "أخرى",
    "Bildirimi Gönder": "إرسال البلاغ",
    "Ne oldu? Tarih, miktar ve yaşadığınız sorunu kısaca anlatın...": "ماذا حدث؟ اذكر التاريخ والكمية والمشكلة باختصار...",
    "Bildiriminiz ORONTES ekibine iletilir. Taraflar arasındaki ticari sorumluluk kullanıcılara aittir; ekip yalnızca inceleme ve arabuluculuk yapar.": "يصل بلاغك إلى فريق أورونتس. المسؤولية التجارية بين الطرفين تقع على المستخدمين؛ والفريق يقوم بالمراجعة والوساطة فقط.",

    /* Paylaşım kartı / QR */
    "Görseli Paylaş": "شارك الصورة",
    "Kartı İndir": "تنزيل البطاقة",
    "Tezgah / Dükkan QR Kodu": "رمز QR للبسطة / المحل",
    "Müşteri okuttuğunda doğrudan bu ilana gider.": "عند مسحه ينتقل الزبون مباشرة إلى هذا الإعلان.",
    "Yazdırılabilir QR Afişi İndir": "تنزيل ملصق QR للطباعة",
    "Görseli indirip WhatsApp veya Instagram'da paylaşın; QR afişini bastırıp tezgahınıza asın.": "نزّل الصورة وشاركها على واتساب أو إنستغرام؛ واطبع ملصق QR وعلّقه على بسطتك.",
    "Paylaşım kartı hazırlanıyor...": "جارٍ إعداد بطاقة المشاركة...",

    /* Hesabım */
    "İlanlarım": "إعلاناتي",
    "Favorilerim": "المفضلة",
    "Gelen / Gönderilen / Bildirimler": "الوارد / المرسل / الإشعارات",
    "Alım Taleplerim": "طلبات الشراء الخاصة بي",
    "Profil Ayarları": "إعدادات الملف الشخصي",
    "Kullanıcı Adı": "اسم المستخدم",
    "Kullanıcı Adı / Ad Soyad": "اسم المستخدم / الاسم الكامل",
    "WhatsApp Tel": "هاتف واتساب",
    "Yeni Şifre (İsteğe Bağlı)": "كلمة مرور جديدة (اختياري)",
    "Boş bırakırsanız değişmez": "إن تركته فارغاً لن يتغير",
    "Mevcut Şifreniz* (Güvenlik İçin Şart)": "كلمة المرور الحالية* (مطلوبة للأمان)",
    "Mevcut şifrenizi girin": "أدخل كلمة المرور الحالية",
    "Değişiklikleri Kaydet": "حفظ التغييرات",
    "Fotoğraf Seç": "اختر صورة",
    "Maksimum 2MB": "الحد الأقصى 2 ميغابايت",
    "Tehlikeli Bölge: Hesabı Kapat": "منطقة خطرة: إغلاق الحساب",
    "Hesabınızı kalıcı olarak kapatmak ve silmek istiyorsanız aşağıdaki butona basabilirsiniz.": "إن أردت إغلاق حسابك وحذفه نهائياً اضغط الزر أدناه.",
    "Hesabımı Kalıcı Olarak Kapat": "إغلاق حسابي نهائياً",
    "Profil Bilgilerini Güncelle": "تحديث بيانات الملف الشخصي",
    "Yeni Alım Talebi Oluştur": "أنشئ طلب شراء جديد",
    "Yeni Toplu Alım Başlat": "ابدأ شراءً جماعياً جديداً",
    "Toplu Alım Kampanyalarım": "حملات الشراء الجماعي الخاصة بي",

    /* Giriş / kayıt */
    "İlan vermek ve teklif iletmek için hesabınıza girin.": "سجّل الدخول لنشر إعلان وإرسال العروض.",
    "Kullanıcı Adı / Ad Soyad*": "اسم المستخدم / الاسم الكامل*",
    "WhatsApp Tel (05XX...)*": "هاتف واتساب (05XX...)*",
    "E-Posta Adresi*": "البريد الإلكتروني*",
    "Şifre*": "كلمة المرور*",
    "Şifremi Unuttum?": "نسيت كلمة المرور؟",
    "Hesabın yok mu? Kayıt Ol": "ليس لديك حساب؟ سجّل",
    "Zaten hesabın var mı? Giriş Yap": "لديك حساب؟ سجّل الدخول",
    "Doğrulama Kodunu Tekrar Gönder": "إعادة إرسال رمز التحقق",

    /* İlan formu */
    "Ücretsiz İlan Oluştur": "أنشئ إعلاناً مجانياً",
    "İlanı Düzenle": "تعديل الإعلان",
    "İlanı Kaydet": "حفظ الإعلان",
    "🌾 Tarım / Ürün": "🌾 زراعة / منتج",
    "🎨 El Sanatları / Girişim": "🎨 حرف يدوية / ريادة",
    "🛠️ Yerel Hizmet / Usta": "🛠️ خدمة محلية / حرفي",
    "Kategori Seçin*": "اختر الفئة*",
    "İlan Başlığı (Örn: Hakiki Zeytinyağı / Boya Ustası)*": "عنوان الإعلان (مثال: زيت زيتون أصلي / دهّان)*",
    "Adres yazın (örn: Kışlak Mah. Reyhanlı)": "اكتب العنوان (مثال: حي كيشلاك، الريحانية)",
    "Bul": "ابحث",
    "Adres yazıp \"Bul\" deyin ya da doğrudan aşağıdaki haritadan tıklayın. İlçe otomatik seçilecektir.": "اكتب العنوان واضغط \"ابحث\"، أو اضغط مباشرة على الخريطة أدناه. سيتم تحديد القضاء تلقائياً.",
    "Tespit edilen ilçe:": "القضاء المُحدد:",
    "Fiyat (TL)*": "السعر (ليرة)*",
    "Birim (KG / Saatlik / Günlük)": "الوحدة (كغ / بالساعة / باليوم)",
    "Ad Soyad / Firma*": "الاسم الكامل / الشركة*",
    "WhatsApp Tel*": "هاتف واتساب*",
    "Kapasite / İşletme Tipi": "السعة / نوع النشاط",
    "👤 Perakende / Tekil Üretici": "👤 تجزئة / منتج فردي",
    "🏢 Toptan / Toplu Üretim": "🏢 جملة / إنتاج كبير",
    "Minimum Sipariş Miktarı": "الحد الأدنى لكمية الطلب",
    "Örn: 500 KG / 1 Ton / 200 Adet": "مثال: 500 كغ / 1 طن / 200 قطعة",
    "Kişiye Özel Üretim (Sipariş Üzerine) Yapılır": "يتم الإنتاج حسب الطلب",
    "🌱 Hasat / Ön Sipariş Tarihi (İsteğe Bağlı)": "🌱 تاريخ الحصاد / الحجز المسبق (اختياري)",
    "Örn: Ekim Ayında Teslim, Gelecek Hafta Çıkacak...": "مثال: التسليم في أكتوبر، سيتوفر الأسبوع القادم...",
    "🌿 Üretici Hikayeniz (İsteğe Bağlı)": "🌿 قصة المنتِج (اختياري)",
    "Hikayesi olan ilanlar alıcıda güven oluşturur ve daha çok teklif alır.": "الإعلانات التي لها قصة تبني الثقة وتحصل على عروض أكثر.",
    "🎥 Kısa Video Linki (YouTube / Instagram)": "🎥 رابط فيديو قصير (يوتيوب / إنستغرام)",
    "Düzenli / Abonelik Siparişi Kabul Ediyorum": "أقبل الطلبات الدورية / الاشتراكات",
    "Görsel (Ürün / Hizmet)": "صورة (منتج / خدمة)",
    "Maksimum dosya boyutu: 8MB": "الحد الأقصى لحجم الملف: 8 ميغابايت",
    "İlan detayları, açıklamalar...": "تفاصيل الإعلان والوصف...",
    "🔥 Acil Rozeti": "🔥 شارة عاجل",
    "🏷️ Fiyatı Düşen İlan": "🏷️ إعلان انخفض سعره",

    /* SSS / destek / yasal */
    "Sıkça Sorulan Sorular": "الأسئلة الشائعة",
    "İlan vermek gerçekten ücretsiz mi?": "هل نشر الإعلان مجاني فعلاً؟",
    "Evet, ORONTES üzerinde tüm üretici, toptancı ve zanaatkarlar ücretsiz ilan açabilir.": "نعم، يمكن لكل المنتجين وتجار الجملة والحرفيين نشر إعلانات مجاناً على أورونتس.",
    "Destek & İletişim": "الدعم والتواصل",
    "Soru, öneri veya destek talepleriniz için bize e-posta ile ulaşabilirsiniz.": "لأي سؤال أو اقتراح أو طلب دعم راسلنا عبر البريد الإلكتروني.",
    "Yasal Uyarı ve Sorumluluk Reddi": "إخلاء المسؤولية القانونية",
    "Yasal Uyarı ve Kullanım Koşulları": "إخلاء المسؤولية وشروط الاستخدام",
    "ORONTES, Hatay bölgesindeki satıcıları ve alıcıları bir araya getiren bağımsız bir ilan platformudur. İlan içeriklerinin ve gerçekleşen ticari anlaşmaların hukuki sorumluluğu kullanıcılara aittir.": "أورونتس منصة إعلانات مستقلة تجمع البائعين والمشترين في منطقة هاتاي. المسؤولية القانونية عن محتوى الإعلانات والاتفاقات التجارية تقع على المستخدمين.",
    "Anladım": "فهمت",
    "İlanı Bildir": "الإبلاغ عن الإعلان",
    "Şikayet Nedeni Seçin*": "اختر سبب الشكوى*",
    "Hatalı Fiyat": "سعر خاطئ",
    "Sahte İlan / Yanıltıcı Görsel": "إعلان مزيف / صورة مضللة",
    "Kişiye Ulaşılamıyor": "تعذّر الوصول إلى الشخص",
    "Uygunsuz İçerik": "محتوى غير لائق",
    "Ek not...": "ملاحظة إضافية...",
    "Gönder": "إرسال",

    /* Kategori analiz modalı */
    "Kategori Analizi": "تحليل الفئة",
    "Otomatik birim dönüşümü ile ortalama fiyatlar": "متوسط الأسعار مع تحويل تلقائي للوحدات",

    /* Diğer */
    "Açıklama...": "الوصف...",
    "Ek açıklama girilmedi.": "لم تتم إضافة وصف.",
    "Açıklama girilmedi.": "لم تتم إضافة وصف.",
    "Zeytin & Yağ": "زيتون وزيت",
    "Narenciye": "حمضيات",
    "Salça & Sos": "معجون وصلصات",
    "Bakliyat & Hububat": "بقوليات وحبوب",
    "Sebze & Sera": "خضار وبيوت محمية",
    "Canlı Hayvan & Süt": "مواشٍ وحليب",
    "Hayvan & Süt": "مواشٍ وحليب",
    "Fide & Tohum": "شتلات وبذور",
    "El Sanatları": "حرف يدوية",
    "Giyim & Aksesuar": "ملابس وإكسسوارات",
    "Ev Yapımı Ürünler": "منتجات منزلية",
    "Tadilat & Tamirat": "ترميم وصيانة",
    "Özel Ders": "دروس خصوصية",
    "Temizlik": "تنظيف",
    "Tarım İşçiliği": "عمالة زراعية",
    "Nakliye & Lojistik": "نقل ولوجستيات",
    /* Hasat takvimi — ürün adları */
    "Sofralık & Yağlık Zeytin": "زيتون المائدة وزيتون العصر",
    "Soğuk Sıkım Zeytinyağı": "زيت زيتون معصور على البارد",
    "Mandalina (Nova / Satsuma)": "يوسفي (نوفا / ساتسوما)",
    "W. Murcott Mandalina": "يوسفي دبليو موركوت",
    "Portakal (Washington / Valencia)": "برتقال (واشنطن / فالنسيا)",
    "Limon (Enterdonat / Mayer)": "ليمون (إنترضونات / ماير)",
    "Greyfurt": "جريب فروت",
    "Salçalık Kırmızı Biber": "فلفل أحمر لصناعة المعجون",
    "Sivri / Çarliston Biber (Sera)": "فلفل رفيع / شارلستون (بيوت محمية)",
    "Domates (Sera)": "بندورة (بيوت محمية)",
    "Patlıcan & Kabak (Sera)": "باذنجان وكوسا (بيوت محمية)",
    "Sofralık Üzüm": "عنب المائدة",
    "Nar": "رمان",
    "İncir": "تين",
    "Muz (Örtüaltı)": "موز (زراعة محمية)",
    "Avokado": "أفوكادو",
    "Karpuz & Kavun": "بطيخ وشمام",
    "Buğday & Arpa": "قمح وشعير",
    "Dane Mısır (2. Ürün)": "ذرة حبوب (محصول ثانٍ)",
    "Pamuk (Kütlü)": "قطن بذرته (كتلو)",
    "Kuru Soğan & Sarımsak": "بصل جاف وثوم",
    "Defne Yaprağı": "ورق الغار",
    "Kekik, Adaçayı & Kuru Bitki": "زعتر ومريمية وأعشاب مجففة",
    "Süzme Bal & Arı Ürünleri": "عسل مصفّى ومنتجات النحل",
    "Süt, Sürk & Tuzlu Yoğurt": "حليب وسورك ولبن مملح",
    "Narenciye Fidanı & Sebze Fidesi": "شتلات حمضيات وشتلات خضار",

    /* Hasat takvimi — ürün notları */
    "Halhalı ve Sarı Haşebi çeşitleri öne çıkar. Ekim–Kasım rekolte zirvesidir; ön bağlantı Eylül başında yapılır.": "يبرز صنفا حلحلي وصاري حشبي. ذروة الموسم في أكتوبر–نوفمبر؛ ويُتفق مسبقاً مع بداية سبتمبر.",
    "Sıkım sezonu hasadın hemen ardından açılır. Yeni sezon (erken hasat) yağ için Kasım ayı takip edilmelidir.": "يبدأ موسم العصر مباشرة بعد الحصاد. لزيت الموسم الجديد (الحصاد المبكر) تابع شهر نوفمبر.",
    "Erkenci çeşitler Ekim ortasında piyasaya çıkar. Zincir market tedarikçileri Eylül’de ön bağlantı yapar.": "تصل الأصناف المبكرة إلى السوق منتصف أكتوبر. موردو سلاسل الأسواق يتفقون مسبقاً في سبتمبر.",
    "İhracatın lokomotifi geç çeşit. Şubat en yoğun dönem; soğuk hava deposu ile Mart sonuna kadar sürebilir.": "الصنف المتأخر قاطرة التصدير. فبراير هو الأكثف؛ وقد يمتد حتى نهاية مارس بالتبريد.",
    "Washington kışın, Valencia ilkbaharda toplanır. Meyve suyu fabrikaları için sıkımlık tonaj bu dönemde bulunur.": "يُقطف الواشنطن شتاءً والفالنسيا ربيعاً. وتتوفر كميات العصر لمصانع العصائر في هذه الفترة.",
    "Enterdonat Eylül sonunda başlar. Depolanabilir olduğu için yıl boyu bağlantı yapılabilir.": "يبدأ الإنترضونات أواخر سبتمبر. وبما أنه قابل للتخزين يمكن التعاقد عليه طوال السنة.",
    "Star Ruby çeşidi ihracatta öne çıkar; Aralık ayı en verimli dönemdir.": "يبرز صنف ستار روبي في التصدير؛ وديسمبر هو الأوفر إنتاجاً.",
    "Hatay usulü salça ve pul biber üretiminin ana dönemi. Eylül ayında toplu alım fiyatları en uygun seviyededir.": "الفترة الرئيسية لإنتاج المعجون والفلفل المجروش على الطريقة الهاتاوية. وأسعار الشراء بالجملة في سبتمبر هي الأنسب.",
    "Örtüaltı üretim sayesinde yılın büyük kısmında tedarik edilebilir; kış aylarında fiyat yükselir.": "بفضل الزراعة المحمية يمكن توريده معظم أيام السنة؛ ويرتفع السعر في أشهر الشتاء.",
    "İki dönemli sera üretimi vardır. Hal ve market tedariki için Mayıs ve Kasım en bol dönemlerdir.": "هناك موسمان للإنتاج المحمي. ومايو ونوفمبر هما الأوفر لتوريد سوق الهال والأسواق.",
    "Restoran ve otel tedarikinde düzenli haftalık alım için uygundur.": "مناسب للشراء الأسبوعي المنتظم لتوريد المطاعم والفنادق.",
    "Hassa üzümü bölgenin tescilli lezzetidir. Ağustos ayı hem sofralık hem pekmezlik için zirve dönemdir.": "عنب حاصا نكهة المنطقة المسجّلة. وأغسطس هو الذروة سواء للمائدة أو لصناعة الدبس.",
    "Hicaznar çeşidi öne çıkar. Nar ekşisi üreticileri için Ekim ayı toplu alım dönemidir.": "يبرز صنف حجاز نار. وأكتوبر هو موسم الشراء بالجملة لمنتجي دبس الرمان.",
    "Taze incir çabuk bozulduğu için kısa mesafeli ve hızlı lojistik gerektirir.": "التين الطازج سريع التلف ويحتاج نقلاً سريعاً ولمسافات قصيرة.",
    "Örtüaltı üretim yıl boyu sürer; kesim yoğunluğu sonbahar–kış aylarındadır.": "الإنتاج المحمي مستمر طوال السنة؛ وكثافة القطف في الخريف والشتاء.",
    "Hass çeşidi hızla yaygınlaşıyor. E-ticaret satıcıları için yüksek katma değerli üründür.": "ينتشر صنف هاس بسرعة. وهو منتج عالي القيمة المضافة لبائعي التجارة الإلكترونية.",
    "Erzin karpuzu tır bazlı toptan alımda yaz aylarının ana ürünüdür.": "بطيخ أرزين هو المنتج الرئيسي صيفاً للشراء بالجملة بالشاحنات.",
    "Amik Ovası hasadı Haziran’da başlar. Un ve yem fabrikaları için ton bazlı alım dönemi.": "يبدأ حصاد سهل العمق في يونيو. وهو موسم الشراء بالأطنان لمصانع الطحين والأعلاف.",
    "Buğday sonrası ikinci ürün olarak ekilir; yem sanayii için sonbaharda tedarik edilir.": "يُزرع محصولاً ثانياً بعد القمح؛ ويُورَّد لصناعة الأعلاف في الخريف.",
    "Amik Ovası kütlü pamuğu çırçır tesisleri için Eylül–Ekim döneminde toplanır.": "يُجمع قطن سهل العمق لمحالج القطن في سبتمبر–أكتوبر.",
    "Depolanabilir ürün; yaz hasadı sonrası kış boyunca toptan tedarik edilebilir.": "منتج قابل للتخزين؛ يمكن توريده بالجملة طوال الشتاء بعد حصاد الصيف.",
    "Türkiye ihracatının önemli bölümü bu bölgeden çıkar; ihracatçılar için kritik sezon.": "يخرج جزء كبير من صادرات تركيا من هذه المنطقة؛ موسم حاسم للمصدّرين.",
    "Çiçeklenme döneminde toplanır. Aktar ve baharat firmaları için ideal alım dönemi.": "يُجمع في فترة الإزهار. موسم مثالي للشراء لمحال العطارة وشركات التوابل.",
    "Narenciye balı ilkbaharda, yayla/çiçek balı yaz sonunda süzülür.": "يُصفّى عسل الحمضيات في الربيع، وعسل الجبال/الزهور في أواخر الصيف.",
    "Yıl boyu tedarik edilebilir; süt verimi ilkbaharda zirve yapar (Sürk/çökelek üretimi).": "يمكن توريده طوال السنة؛ وإنتاج الحليب يبلغ ذروته في الربيع (إنتاج السورك/القريشة).",
    "Dikim öncesi dönemlerde talep artar. Sera üreticileri için Ağustos–Eylül fide dönemidir.": "يزداد الطلب قبل مواسم الزراعة. وأغسطس–سبتمبر هو موسم الشتلات لمزارعي البيوت المحمية.",

    /* Kategori rozetleri (emoji + ad) */
    "🐄 Canlı Hayvan & Süt": "🐄 مواشٍ وحليب",
    "🫒 Zeytin & Yağ": "🫒 زيتون وزيت",

    /* Takvim özeti / altbilgi */
    "hasat / tedarik sezonunda.": "في موسم الحصاد / التوريد.",
    "© 2026 ORONTES Hatay Yerel Pazarı.": "© 2026 أورونتس — سوق هاتاي المحلي.",
    "Canlı Piyasa Endeksi:": "مؤشر السوق المباشر:",
    "email@domain.com": "email@domain.com"
};

/* ---- 2) İÇİNDE DEĞİŞKEN GEÇEN KALIPLAR (parça eşleme) ---- */
window.I18N_FRAGMENTS = {
    "İlan/Hizmet Bulundu": "إعلان/خدمة",
    "aktif ilan": "إعلان نشط",
    "talep listelendi": "طلب معروض",
    "açık alım talebi": "طلب شراء مفتوح",
    "kampanya listelendi": "حملة معروضة",
    "aktif toplu alım": "شراء جماعي نشط",
    "Aranan miktar:": "الكمية المطلوبة:",
    "Teslim / Termin:": "التسليم / الموعد:",
    "Son katılım:": "آخر موعد للمشاركة:",
    "Hedef fiyat:": "السعر المستهدف:",
    "Hedef / Bütçe": "الهدف / الميزانية",
    "Min. sipariş:": "الحد الأدنى للطلب:",
    "Toplanan:": "المجمّع:",
    "Hedef:": "الهدف:",
    "katılımcı": "مشارك",
    "Vitrinde": "في المعرض",
    "uygun ilan var": "إعلان مناسب",
    "Eski:": "السابق:",
    "Üye:": "عضو منذ:",
    "Henüz değerlendirme yok": "لا توجد تقييمات بعد",
    "Az önce": "قبل قليل",
    "dk önce": "دقيقة مضت",
    "saat önce": "ساعة مضت",
    "gün önce": "يوم مضى",
    "ay önce": "شهر مضى",
    "ürün hasat / tedarik sezonunda.": "منتجاً في موسم الحصاد / التوريد.",
    "Hatay genelinde": "في عموم هاتاي",
    "ilçesinde": "في قضاء",
    "ayında": "في شهر",
    "ayında başlayacaklar:": "ما سيبدأ في شهر:",
    "Bu ay": "هذا الشهر",
    "İlan)": "إعلان)",
    "İlanlar": "إعلانات",
    "BİRLİKTE AL:": "شراء جماعي:",
    "Aktif Kampanya": "حملة نشطة",
    "ALICI ARIYOR:": "مشترٍ يبحث:",
    "Aktif Alım Talebi": "طلب شراء نشط",
    "ürün": "منتجاً",
    "Fiyatlar Düşüşte": "الأسعار تنخفض",
    "Fiyatlar Yükselişte": "الأسعار ترتفع",
    "Sitede henüz aktif ilan bulunmuyor.": "لا توجد إعلانات نشطة بعد.",
    "Bu kategoride henüz ilan yok.": "لا توجد إعلانات في هذه الفئة بعد.",
    "Kullanıcının aktif ilanı yok.": "لا توجد إعلانات نشطة لهذا المستخدم.",
    "Henüz favori ilanınız bulunmuyor.": "لا توجد إعلانات مفضلة بعد.",
    "Henüz verdiğiniz bir ilan bulunmuyor.": "لم تنشر أي إعلان بعد.",
    "Aradığınız kriterlere uygun sonuç bulunamadı.": "لا توجد نتائج مطابقة لبحثك.",
    "Durum:": "الحالة:",
    "Beklemede": "قيد الانتظار",
    "Onaylandı": "مقبول",
    "Reddedildi": "مرفوض",
    "Onayla": "قبول",
    "Reddet": "رفض",
    "GELEN TALEP": "طلب وارد",
    "GÖNDERDİĞİM TALEP": "طلب أرسلته",
    "HASAT BİLDİRİMİ": "تنبيه حصاد",
    "FAVORİ BİLDİRİMİ": "تنبيه مفضلة",
    "YÖNETİM BİLDİRİMİ": "إشعار من الإدارة",
    "Şikâyetiniz incelendi: işlem yapıldı": "تمت مراجعة شكواك: تم اتخاذ إجراء",
    "Şikâyetiniz incelendi: reddedildi": "تمت مراجعة شكواك: رُفضت",
    "İlanınız yayından kaldırıldı": "تمت إزالة إعلانك",
    "İlanınızla ilgili bir şikâyet haklı bulundu": "تبيّن أن شكوى حول إعلانك محقّة",
    "İlanınızla ilgili bir şikâyet incelendi": "تمت مراجعة شكوى حول إعلانك",
    "Sorun bildiriminiz çözüldü": "تم حل البلاغ الذي قدمته",
    "Sorun bildiriminiz reddedildi": "تم رفض البلاغ الذي قدمته",
    "Sizinle ilgili bir sorun bildirimi incelendi": "تمت مراجعة بلاغ يخصّك",
    "İlanı İncele": "عرض الإعلان",
    "Gönderen:": "المُرسل:",
    "Not:": "ملاحظة:"
};

/* ---- 3) DOM ÇEVİRİ MOTORU ---- */
window._i18nBusy = false;

window.ARABIC_RE = /[\u0600-\u06FF]/;

window.translateDom = function (root) {
    const ARABIC_RE = window.ARABIC_RE;
    const isAr = window.currentLang === 'ar';
    const DICT = window.I18N_TR2AR || {};
    const FRAG = window.I18N_FRAGMENTS || {};
    const fragKeys = Object.keys(FRAG).sort((a, b) => b.length - a.length);

    window._i18nBusy = true;
    try {
        const base = root || document.body;
        const list = [base, ...base.querySelectorAll('*')];

        list.forEach(el => {
            const tag = el.tagName;
            if (!tag || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'CANVAS' || tag === 'IFRAME' || tag === 'SVG' || tag === 'PRE' || tag === 'CODE') return;

            /* Metin düğümleri (data-i18n olanlar anahtar sistemine bırakılır) */
            if (!el.hasAttribute('data-i18n')) {
                const kids = el.childNodes;
                for (let i = 0; i < kids.length; i++) {
                    const node = kids[i];
                    if (node.nodeType !== 3) continue;
                    if (!node.nodeValue || !node.nodeValue.trim()) continue;

                    const attr = 'trTxt' + i;
                    const cur = node.nodeValue;

                    /* Türkçe'ye dönüş: yalnızca TÜRKÇE önbellek varsa geri yükle.
                       (JS tarafından Arapça basılmış metinler zaten yeniden çizilir.) */
                    if (!isAr) {
                        const cached = el.dataset[attr];
                        if (cached !== undefined && !ARABIC_RE.test(cached)) node.nodeValue = cached;
                        continue;
                    }

                    /* Zaten Arapça olan metin (JS üretmiş olabilir) önbelleğe alınmaz */
                    if (ARABIC_RE.test(cur)) continue;

                    if (el.dataset[attr] === undefined) el.dataset[attr] = cur;
                    const orig = el.dataset[attr];
                    const key = orig.trim();
                    if (DICT[key]) {
                        node.nodeValue = orig.replace(key, DICT[key]);
                    } else {
                        /* Emoji ile başlayan etiketler: emoji korunur, metin çevrilir */
                        const emojiSplit = key.match(/^([^\p{L}\p{N}]+)(.+)$/u);
                        if (emojiSplit && DICT[emojiSplit[2].trim()]) {
                            node.nodeValue = orig.replace(key, emojiSplit[1] + DICT[emojiSplit[2].trim()]);
                            continue;
                        }

                        /* " · " ile ayrılmış listeler (ilçe zincirleri) parça parça çevrilir */
                        if (key.indexOf(' · ') !== -1) {
                            const parts = key.split(' · ');
                            if (parts.every(pp => DICT[pp.trim()])) {
                                node.nodeValue = orig.replace(key, parts.map(pp => DICT[pp.trim()]).join(' · '));
                                continue;
                            }
                        }
                        let out = orig, changed = false;
                        for (const fk of fragKeys) {
                            if (out.indexOf(fk) !== -1) { out = out.split(fk).join(FRAG[fk]); changed = true; }
                        }
                        node.nodeValue = changed ? out : orig;
                    }
                }
            }

            /* Placeholder */
            if (el.hasAttribute && el.hasAttribute('placeholder') && !el.hasAttribute('data-i18n-ph')) {
                const curPh = el.getAttribute('placeholder') || '';
                if (el.dataset.trPh2 === undefined && !ARABIC_RE.test(curPh)) el.dataset.trPh2 = curPh;
                const o = el.dataset.trPh2;
                if (o !== undefined) el.setAttribute('placeholder', isAr ? (DICT[o.trim()] || o) : o);
            }

            /* Title (tooltip) */
            if (el.hasAttribute && el.hasAttribute('title') && !el.hasAttribute('data-i18n-title')) {
                const curTi = el.getAttribute('title') || '';
                if (el.dataset.trTitle2 === undefined && !ARABIC_RE.test(curTi)) el.dataset.trTitle2 = curTi;
                const o = el.dataset.trTitle2;
                if (o !== undefined) el.setAttribute('title', isAr ? (DICT[o.trim()] || o) : o);
            }
        });

        /* Sayfa başlığı */
        if (!window._origDocTitle) window._origDocTitle = document.title;
        document.title = isAr ? (DICT[window._origDocTitle] || window._origDocTitle) : window._origDocTitle;
    } catch (e) {
        console.warn('Çeviri sırasında hata:', e);
    } finally {
        window._i18nBusy = false;
    }
};

/* ---- 4) applyLanguage'i sarmala: anahtar tabanlı geçişten sonra ifade tabanlı geçiş ---- */
(function () {
    const origApply = window.applyLanguage;
    window.applyLanguage = function (lang) {
        origApply(lang);
        window.translateDom(document.body);
    };
})();

/* ---- 5) Sonradan basılan içeriği (kartlar, modallar) otomatik çevir ---- */
window._i18nObserver = new MutationObserver(() => {
    if (window.currentLang !== 'ar' || window._i18nBusy) return;
    clearTimeout(window._i18nTimer);
    window._i18nTimer = setTimeout(() => window.translateDom(document.body), 80);
});
try {
    window._i18nObserver.observe(document.body, { childList: true, subtree: true });
} catch (e) { console.warn('Çeviri gözlemcisi başlatılamadı:', e); }

/* ---- 6) Sayfa açılışında seçili dili yeniden uygula (sarmalayıcı sonrası) ---- */
window.applyLanguage(window.currentLang);

/* =========================================================================================
   SÜRÜM DENETİMİ
   index.html ile app.js'in AYNI sürümden olduğunu doğrular. Biri eski kalırsa
   butonlar sessizce çalışmaz; bu denetim durumu ekranda açıkça bildirir.
   ========================================================================================= */
window.ORONTES_BUILD = '2026.12.26.1';

window.checkOrontesBuild = function () {
    const meta = document.querySelector('meta[name="orontes-build"]');
    const htmlBuild = meta ? meta.getAttribute('content') : null;
    if (htmlBuild === window.ORONTES_BUILD) return true;

    console.error('ORONTES: index.html (' + (htmlBuild || 'sürüm damgası yok') +
        ') ile app.js (' + window.ORONTES_BUILD + ') sürümleri uyuşmuyor.');

    const bar = document.createElement('div');
    bar.id = 'orontes-version-warning';
    bar.style.cssText = 'position:fixed; left:0; right:0; bottom:0; z-index:100000; background:#b91c1c; color:#fff; padding:12px 16px; font-family:system-ui,sans-serif; font-size:13px; line-height:1.5; box-shadow:0 -4px 12px rgba(0,0,0,.25);';
    bar.innerHTML =
        '<b>⚠️ Dosya sürümleri uyuşmuyor.</b> ' +
        'index.html: <b>' + (htmlBuild || 'damgasız (eski)') + '</b> · app.js: <b>' + window.ORONTES_BUILD + '</b>. ' +
        'Bu yüzden bazı butonlar çalışmayabilir. Her iki dosyayı da <b>aynı sürümden</b> yükleyip <b>Ctrl+F5</b> yapın.' +
        '<button onclick="this.parentElement.remove()" style="margin-left:12px; background:#fff; color:#b91c1c; border:0; padding:5px 12px; border-radius:6px; font-weight:700; cursor:pointer;">Kapat</button>';

    if (document.body) document.body.appendChild(bar);
    return false;
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.checkOrontesBuild());
} else {
    window.checkOrontesBuild();
}

/* =========================================================================================
   ORONTES — MODÜL 5: KADEMELİ ÜRETİCİ DOĞRULAMA (HİBRİT MODEL)
   Aşama 1 — Tarımsal Üreticiler: ÇKS Belgesi / Ziraat Odası Faaliyet Belgesi
   Yapı, ileride yeni doğrulama katmanları eklenecek şekilde tasarlanmıştır.
   ========================================================================================= */

/* ------------------------------- YAPILANDIRMA ------------------------------- */

/* Yeni bir doğrulama katmanı eklemek için bu nesneye yeni bir kayıt eklemek yeterlidir. */
window.VERIFICATION_TYPES = {
    cks: {
        id: 'cks',
        label: 'ÇKS Onaylı Çiftçi',
        shortLabel: 'ÇKS ONAYLI',
        icon: 'fa-wheat-awn',
        docName: 'ÇKS Belgesi (Çiftçi Kayıt Sistemi)',
        help: 'e-Devlet → "Çiftçi Kayıt Sistemi (ÇKS) Belgesi Sorgulama" ekranından barkodlu belgenizi alın; ekran görüntüsünü veya fotoğrafını yükleyin.',
        forTypes: ['tarim']
    },
    ziraat_odasi: {
        id: 'ziraat_odasi',
        label: 'Ziraat Odası Onaylı Üretici',
        shortLabel: 'ZİRAAT ODASI ONAYLI',
        icon: 'fa-certificate',
        docName: 'Ziraat Odası Faaliyet Belgesi',
        help: 'Bağlı bulunduğunuz ilçe Ziraat Odası’ndan aldığınız Faaliyet Belgesi’nin fotoğrafını yükleyin.',
        forTypes: ['tarim']
    }
};

window.VERIFICATION_STATUS = {
    PENDING: 'Beklemede',
    APPROVED: 'Onaylandı',
    REJECTED: 'Reddedildi'
};

/* Site sahibi e-postası — Firebase'de "admins" düğümü kurulana kadar yönetici girişi sağlar.
   NOT: Asıl güvenlik Firebase kurallarındadır; bu yalnızca arayüzü açar. */
window.ORONTES_ADMIN_EMAILS = ['orontesdestek@gmail.com'];

window.verifiedProducers = {};   // { uid: { type, label, approvedAt } }  — herkese açık dizin
window.adminUids = {};
window.myVerification = null;
window.adminVerificationList = [];
window.activeReviewUid = null;

/* ------------------------------- YARDIMCILAR ------------------------------- */

window.isCurrentUserAdmin = function () {
    if (!window.currentUser) return false;
    if (window.adminUids && window.adminUids[window.currentUser.uid]) return true;
    const email = String(window.currentUser.email || '').toLocaleLowerCase('tr-TR');
    return (window.ORONTES_ADMIN_EMAILS || [])
        .map(e => String(e).toLocaleLowerCase('tr-TR'))
        .indexOf(email) !== -1;
};

window.getProducerVerification = function (uid) {
    if (!uid || !window.verifiedProducers) return null;
    return window.verifiedProducers[uid] || null;
};

window.isProducerVerified = function (uid) {
    return !!window.getProducerVerification(uid);
};

/* İlan kartlarında, görselin üzerinde görünen rozet — sitenin koyu yeşil + altın paleti.
   Kartta sade tek bir etiket; belge türü (ÇKS / Ziraat Odası) ipucu metninde ve ilan detayında. */
window.getVerifiedCardBadge = function (uid) {
    const v = window.getProducerVerification(uid);
    if (!v) return '';
    const t = window.VERIFICATION_TYPES[v.type] || {};
    return '<span class="verified-card-badge inline-flex items-center gap-1 bg-lux-dark/90 text-lux-gold border border-lux-gold/60 font-bold text-[9px] px-2 py-0.5 rounded-md shadow-sm backdrop-blur-sm" title="' +
        escapeHtml((t.label || 'Doğrulanmış Üretici') + ' — Belge Orontes tarafından incelenmiştir. Rozet ürün kalitesini veya alışverişi garanti etmez.') + '">' +
        '<i class="fa-solid fa-circle-check"></i><span>Doğrulanmış Üretici</span></span>';
};

/* Detay / profil ekranlarında görünen geniş rozet (belge türüyle birlikte) */
window.getVerifiedFullBadge = function (uid, dark) {
    const v = window.getProducerVerification(uid);
    if (!v) return '';
    const t = window.VERIFICATION_TYPES[v.type] || {};
    const tarih = v.approvedAt ? new Date(v.approvedAt).toLocaleDateString('tr-TR', { year: 'numeric', month: 'long' }) : '';
    // Açık zeminde koyu yeşil+altın; koyu zeminde (satıcı profili başlığı) altın+koyu yeşil
    const cls = dark
        ? 'bg-lux-gold text-lux-dark border-lux-gold'
        : 'bg-lux-dark text-lux-gold border-lux-dark';
    return '<span class="' + cls + ' border text-[10px] font-bold px-2.5 py-1 rounded-lg inline-flex items-center gap-1.5" ' +
        'title="' + escapeHtml(tarih ? tarih + ' tarihinde onaylandı' : 'Onaylandı') + '">' +
        '<i class="fa-solid ' + escapeHtml(t.icon || 'fa-circle-check') + '"></i>' +
        escapeHtml(t.label || 'Doğrulanmış Üretici') + '</span>' +
        '<span class="block mt-1 text-xs leading-relaxed">Üretici belgesi Orontes tarafından incelendi. Bu rozet ürün kalitesini veya alışverişi garanti etmez.</span>';
};

/* Belge görselini okunabilirliği koruyarak küçültür (QR'ın okunabilmesi için çözünürlük yüksek tutulur) */
window.compressDocumentImage = function (file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type || !file.type.startsWith('image/')) {
            reject(new Error('Lütfen belgenin ekran görüntüsünü veya fotoğrafını (JPG/PNG) yükleyin.'));
            return;
        }
        const sizeMb = file.size / (1024 * 1024);
        if (sizeMb > 10) {
            reject(new Error('Dosya çok büyük (' + sizeMb.toFixed(1) + 'MB). En fazla 10MB olmalıdır.'));
            return;
        }
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Dosya okunamadı.'));
        reader.readAsDataURL(file);
        reader.onload = (ev) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Görsel işlenemedi.'));
            img.onload = () => {
                const MAX = 1400;   // belge metni ve karekod okunabilir kalsın
                let w = img.width, h = img.height;
                if (w > h && w > MAX) { h *= MAX / w; w = MAX; }
                else if (h > MAX) { w *= MAX / h; h = MAX; }
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', 0.82));
            };
            img.src = ev.target.result;
        };
    });
};

/* ------------------------------- HERKESE AÇIK DİZİN ------------------------------- */

window.startVerifiedProducersListener = function () {
    try {
        const q = ref(db, 'verifiedProducers');
        onValue(q, (snap) => {
            window.verifiedProducers = snap.val() || {};
            // Rozetlerin anında görünmesi için listeleri tazele.
            // "Sadece doğrulanmış" filtresi açıksa sonuç kümesi değişir; filtreyi yeniden uygula.
            if (window.verifiedOnlyFilter && typeof window.executeLocalFilters === 'function') window.executeLocalFilters();
            else if (typeof window.renderListings === 'function') window.renderListings();
            if (typeof window.renderBuyRequests === 'function') window.renderBuyRequests();
        }, (err) => {
            console.warn('Doğrulanmış üretici listesi okunamadı:', err);
        });
    } catch (err) {
        console.warn('Doğrulama dizini başlatılamadı:', err);
    }

    try {
        onValue(ref(db, 'admins'), (snap) => {
            window.adminUids = snap.val() || {};
            window.refreshAdminButton();
        }, () => { /* kural kısıtlıysa sessiz geç */ });
    } catch (e) {}
};

/* ---------------- YÖNETİCİ BİLDİRİM MERKEZİ ---------------- */

window.REPORT_STATUS = {
    NEW: 'Yeni',
    REVIEWING: 'İnceleniyor',
    RESOLVED: 'İşlem Yapıldı',
    DISMISSED: 'Reddedildi'
};

/* "Sorun Bildir" (anlaşmazlık) kayıtları — açık bildirim 'İnceleniyor' durumuyla gelir */
window.DISPUTE_STATUS = {
    OPEN: 'İnceleniyor',
    RESOLVED: 'Çözüldü',
    DISMISSED: 'Reddedildi'
};

window.adminReportList = [];
window.adminDisputeList = [];
window.activeReportId = null;
window.activeAdminDisputeId = null;
window.adminActiveTab = 'verifications';
window.adminVerifError = null;
window.adminReportError = null;
window.adminDisputeError = null;
window.adminVerificationsUnsub = null;
window.adminReportsUnsub = null;
window.adminDisputesUnsub = null;
window.adminListenersActive = false;
window.adminVerifFirstLoad = true;
window.adminReportsFirstLoad = true;
window.adminDisputesFirstLoad = true;
window.adminLastPendingVerif = 0;
window.adminLastNewReports = 0;
window.adminLastOpenDisputes = 0;

/* Eski kayıtlarda durum alanı bulunmayabilir; bunlar "Yeni" sayılır. */
window.getReportStatus = function (report) {
    return (report && report.status) ? report.status : window.REPORT_STATUS.NEW;
};

window.getDisputeStatus = function (dispute) {
    return (dispute && dispute.status) ? dispute.status : window.DISPUTE_STATUS.OPEN;
};

window.isPermissionError = function (err) {
    const code = String((err && (err.code || err.message)) || '').toLowerCase();
    return code.indexOf('permission') !== -1 || code.indexOf('denied') !== -1;
};

/* Yönetici oturumdayken doğrulama başvuruları ve şikâyetler canlı dinlenir:
   yeni bir kayıt geldiği anda rozet ve listeler kendiliğinden güncellenir. */
window.startAdminListeners = function () {
    if (window.adminListenersActive || !window.isCurrentUserAdmin()) return;
    window.adminListenersActive = true;

    try {
        window.adminVerificationsUnsub = onValue(ref(db, 'verifications'), (snap) => {
            const data = snap.val() || {};
            window.adminVerificationList = Object.keys(data).map(uid => Object.assign({ uid: uid }, data[uid]));
            window.adminVerifError = null;

            const bekleyen = window.getAdminPendingVerificationCount();
            if (!window.adminVerifFirstLoad && bekleyen > window.adminLastPendingVerif) {
                window.showToast('🔔 Yeni üretici doğrulama başvurusu geldi. (' + bekleyen + ' bekliyor)', 'success');
            }
            window.adminLastPendingVerif = bekleyen;
            window.adminVerifFirstLoad = false;

            window.onAdminDataChanged();
        }, (err) => {
            console.warn('Doğrulama başvuruları okunamadı:', err);
            window.adminVerifError = err;
            window.adminVerificationList = [];
            window.onAdminDataChanged();
        });
    } catch (err) {
        window.adminVerifError = err;
    }

    try {
        window.adminReportsUnsub = onValue(ref(db, 'reports'), (snap) => {
            const data = snap.val() || {};
            window.adminReportList = Object.keys(data).map(id => Object.assign({ id: id }, data[id]));
            window.adminReportError = null;

            const yeni = window.getAdminNewReportCount();
            if (!window.adminReportsFirstLoad && yeni > window.adminLastNewReports) {
                window.showToast('🚩 Yeni ilan şikâyeti bildirildi. (' + yeni + ' yeni)', 'warning');
            }
            window.adminLastNewReports = yeni;
            window.adminReportsFirstLoad = false;

            window.onAdminDataChanged();
        }, (err) => {
            console.warn('İlan şikâyetleri okunamadı:', err);
            window.adminReportError = err;
            window.adminReportList = [];
            window.onAdminDataChanged();
        });
    } catch (err) {
        window.adminReportError = err;
    }

    try {
        window.adminDisputesUnsub = onValue(ref(db, 'disputes'), (snap) => {
            const data = snap.val() || {};
            window.adminDisputeList = Object.keys(data).map(id => Object.assign({ id: id }, data[id]));
            window.adminDisputeError = null;

            const acik = window.getAdminOpenDisputeCount();
            if (!window.adminDisputesFirstLoad && acik > window.adminLastOpenDisputes) {
                window.showToast('🛡️ Yeni sorun bildirimi geldi. (' + acik + ' açık)', 'warning');
            }
            window.adminLastOpenDisputes = acik;
            window.adminDisputesFirstLoad = false;

            window.onAdminDataChanged();
        }, (err) => {
            console.warn('Sorun bildirimleri okunamadı:', err);
            window.adminDisputeError = err;
            window.adminDisputeList = [];
            window.onAdminDataChanged();
        });
    } catch (err) {
        window.adminDisputeError = err;
    }
};

window.stopAdminListeners = function () {
    try { if (typeof window.adminVerificationsUnsub === 'function') window.adminVerificationsUnsub(); } catch (e) {}
    try { if (typeof window.adminReportsUnsub === 'function') window.adminReportsUnsub(); } catch (e) {}
    try { if (typeof window.adminDisputesUnsub === 'function') window.adminDisputesUnsub(); } catch (e) {}
    window.adminVerificationsUnsub = null;
    window.adminReportsUnsub = null;
    window.adminDisputesUnsub = null;
    window.adminListenersActive = false;
    window.adminVerificationList = [];
    window.adminReportList = [];
    window.adminDisputeList = [];
    window.adminVerifError = null;
    window.adminReportError = null;
    window.adminDisputeError = null;
    window.adminVerifFirstLoad = true;
    window.adminReportsFirstLoad = true;
    window.adminDisputesFirstLoad = true;
    window.adminLastPendingVerif = 0;
    window.adminLastNewReports = 0;
    window.adminLastOpenDisputes = 0;
    window.updateAdminBadge();
};

/* Yönetici verisi her değiştiğinde rozet + açık olan liste tazelenir */
window.onAdminDataChanged = function () {
    window.updateAdminBadge();
    const modal = document.getElementById('admin-modal');
    if (modal && !modal.classList.contains('hidden')) {
        window.renderAdminVerifications();
        window.renderAdminReports();
        window.renderAdminDisputes();
    }
    window.refreshAdminRulesWarning();
};

window.getAdminPendingVerificationCount = function () {
    return (window.adminVerificationList || [])
        .filter(v => v && v.status === window.VERIFICATION_STATUS.PENDING).length;
};

window.getAdminNewReportCount = function () {
    return (window.adminReportList || [])
        .filter(r => window.getReportStatus(r) === window.REPORT_STATUS.NEW).length;
};

window.getAdminOpenDisputeCount = function () {
    return (window.adminDisputeList || [])
        .filter(d => window.getDisputeStatus(d) === window.DISPUTE_STATUS.OPEN).length;
};

/* Yalnızca yöneticiye görünen "kaç yeni bildirim var" sayacı */
window.updateAdminBadge = function () {
    const badge = document.getElementById('admin-notif-badge');
    const isAdmin = window.isCurrentUserAdmin();

    const pendingVerif = isAdmin ? window.getAdminPendingVerificationCount() : 0;
    const newReports = isAdmin ? window.getAdminNewReportCount() : 0;
    const openDisputes = isAdmin ? window.getAdminOpenDisputeCount() : 0;
    const total = pendingVerif + newReports + openDisputes;

    if (badge) {
        if (isAdmin && total > 0) {
            badge.innerText = total > 99 ? '99+' : String(total);
            badge.title = `${pendingVerif} bekleyen doğrulama başvurusu · ${newReports} yeni ilan şikâyeti · ${openDisputes} açık sorun bildirimi`;
            badge.classList.remove('hidden');
            badge.style.display = 'flex';
        } else {
            badge.classList.add('hidden');
            badge.style.display = 'none';
        }
    }

    const vTabBadge = document.getElementById('admin-tab-badge-verifications');
    if (vTabBadge) {
        vTabBadge.innerText = String(pendingVerif);
        vTabBadge.classList.toggle('hidden', !(isAdmin && pendingVerif > 0));
    }

    const rTabBadge = document.getElementById('admin-tab-badge-reports');
    if (rTabBadge) {
        rTabBadge.innerText = String(newReports);
        rTabBadge.classList.toggle('hidden', !(isAdmin && newReports > 0));
    }

    const dTabBadge = document.getElementById('admin-tab-badge-disputes');
    if (dTabBadge) {
        dTabBadge.innerText = String(openDisputes);
        dTabBadge.classList.toggle('hidden', !(isAdmin && openDisputes > 0));
    }

    const summary = document.getElementById('admin-summary');
    if (summary) {
        summary.innerHTML = total > 0
            ? `<b class="text-red-600">${total} yeni bildirim</b> · ${pendingVerif} bekleyen doğrulama başvurusu · ${newReports} yeni ilan şikâyeti · ${openDisputes} açık sorun bildirimi`
            : 'Bekleyen yeni bildiriminiz yok.';
    }
};

window.refreshAdminButton = function () {
    const btn = document.getElementById('admin-panel-btn');
    const wrap = document.getElementById('admin-panel-btn-wrap');
    const isAdmin = window.isCurrentUserAdmin();

    if (btn) btn.classList.toggle('hidden', !isAdmin);
    if (wrap) wrap.classList.toggle('hidden', !isAdmin);

    if (isAdmin) window.startAdminListeners();
    else window.stopAdminListeners();

    window.updateAdminBadge();
};

/* ------------------------------- ÜRETİCİ TARAFI ------------------------------- */

window.loadMyVerification = async function () {
    const box = document.getElementById('tab-content-verification');
    if (!box) return;

    if (!window.currentUser) {
        box.innerHTML = '<p class="text-xs text-gray-400 italic">Doğrulama için giriş yapmalısınız.</p>';
        return;
    }

    box.innerHTML = '<p class="text-xs text-gray-400">Yükleniyor...</p>';

    let rec = null;
    try {
        const snap = await get(ref(db, 'verifications/' + window.currentUser.uid));
        rec = snap.exists() ? snap.val() : null;
    } catch (err) {
        console.warn('Doğrulama kaydı okunamadı:', err);
    }
    window.myVerification = rec;
    window.renderMyVerification(rec);
};

window.renderMyVerification = function (rec) {
    const box = document.getElementById('tab-content-verification');
    if (!box) return;

    const status = rec && rec.status;
    const type = rec && window.VERIFICATION_TYPES[rec.type];

    let html = `
        <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 mb-3">
            <span class="text-xs font-bold text-emerald-900 block mb-1">
                <i class="fa-solid fa-shield-halved mr-1"></i> Doğrulanmış Üretici Rozeti
            </span>
            <p class="text-[11px] text-emerald-800 leading-relaxed">
                Belgenizi doğrulattığınızda ilanlarınızda <b>yeşil onay rozeti</b> görünür.
                Alıcılar doğrulanmış üreticilere daha çok güvenir ve daha çok teklif gönderir.
            </p>
        </div>
    `;

    if (status === window.VERIFICATION_STATUS.APPROVED) {
        const tarih = rec.approvedAt ? new Date(rec.approvedAt).toLocaleDateString('tr-TR') : '-';
        html += `
            <div class="bg-white border-2 border-emerald-500 rounded-xl p-4 text-center">
                <i class="fa-solid fa-circle-check text-emerald-600 text-3xl block mb-2"></i>
                <span class="text-sm font-bold text-emerald-800 block">${escapeHtml(type ? type.label : 'Doğrulanmış Üretici')}</span>
                <span class="text-[11px] text-gray-500 block mt-1">Onay tarihi: ${escapeHtml(tarih)}</span>
                <button onclick="window.openVerificationForm()" class="mt-3 text-[11px] text-lux-olive hover:underline font-semibold">
                    Belgeyi güncelle / yeniden gönder
                </button>
            </div>
        `;
    } else if (status === window.VERIFICATION_STATUS.PENDING) {
        html += `
            <div class="bg-amber-50 border border-amber-300 rounded-xl p-4 text-center">
                <i class="fa-solid fa-hourglass-half text-amber-600 text-2xl block mb-2"></i>
                <span class="text-sm font-bold text-amber-900 block">Başvurunuz inceleniyor</span>
                <span class="text-[11px] text-amber-800 block mt-1">
                    ${escapeHtml(type ? type.docName : 'Belge')} · ${rec.submittedAt ? escapeHtml(new Date(rec.submittedAt).toLocaleDateString('tr-TR')) : ''}
                </span>
                <button onclick="window.openVerificationForm()" class="mt-3 text-[11px] text-lux-olive hover:underline font-semibold">
                    Başvuruyu güncelle
                </button>
            </div>
        `;
    } else if (status === window.VERIFICATION_STATUS.REJECTED) {
        html += `
            <div class="bg-red-50 border border-red-300 rounded-xl p-4">
                <div class="text-center">
                    <i class="fa-solid fa-circle-xmark text-red-600 text-2xl block mb-2"></i>
                    <span class="text-sm font-bold text-red-900 block">Başvurunuz onaylanmadı</span>
                </div>
                ${rec.rejectReason ? `<p class="text-[11px] text-red-800 bg-white/70 border border-red-200 rounded-lg p-2 mt-2">
                    <b>Gerekçe:</b> ${escapeHtml(rec.rejectReason)}</p>` : ''}
                <button onclick="window.openVerificationForm()" class="w-full mt-3 bg-lux-dark hover:bg-lux-olive text-white font-bold py-2 rounded-lg text-xs transition">
                    Yeniden Başvur
                </button>
            </div>
        `;
    } else {
        html += `
            <button onclick="window.openVerificationForm()" class="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl text-xs transition">
                <i class="fa-solid fa-id-card mr-1"></i> Doğrulama Başvurusu Yap
            </button>
            <div class="mt-3 space-y-2">
                ${Object.keys(window.VERIFICATION_TYPES).map(k => {
                    const t = window.VERIFICATION_TYPES[k];
                    return `<div class="bg-lux-bg/50 border border-gray-200 rounded-lg p-2.5">
                        <span class="text-[11px] font-bold text-lux-dark block"><i class="fa-solid ${escapeHtml(t.icon)} text-emerald-600 mr-1"></i>${escapeHtml(t.docName)}</span>
                        <span class="text-[10px] text-gray-500 block mt-0.5">${escapeHtml(t.help)}</span>
                    </div>`;
                }).join('')}
            </div>
        `;
    }

    box.innerHTML = html;
};

window.openVerificationForm = function () {
    if (!window.currentUser) {
        window.showToast("Doğrulama için giriş yapmalısınız.", "warning");
        window.openAuthModal('login');
        return;
    }

    const form = document.getElementById('verification-form');
    if (form) form.reset();
    document.getElementById('verif-doc-preview').innerHTML = '';
    document.getElementById('verif-doc-base64').value = '';

    const sel = document.getElementById('verif-type');
    if (sel && !sel.options.length) {
        Object.keys(window.VERIFICATION_TYPES).forEach(k => {
            const t = window.VERIFICATION_TYPES[k];
            const opt = document.createElement('option');
            opt.value = t.id;
            opt.innerText = t.docName;
            sel.appendChild(opt);
        });
    }
    window.onVerificationTypeChange();

    const nameEl = document.getElementById('verif-fullname');
    if (nameEl) nameEl.value = window.userExtraData.username || window.currentUser.displayName || '';

    document.getElementById('account-modal').classList.add('hidden');
    document.getElementById('verification-modal').classList.remove('hidden');
};

window.closeVerificationModal = function () {
    document.getElementById('verification-modal').classList.add('hidden');
};

window.onVerificationTypeChange = function () {
    const sel = document.getElementById('verif-type');
    const help = document.getElementById('verif-help');
    if (!sel || !help) return;
    const t = window.VERIFICATION_TYPES[sel.value];
    help.innerText = t ? t.help : '';
};

window.previewVerificationDoc = async function (input) {
    const file = input.files && input.files[0];
    if (!file) return;

    const preview = document.getElementById('verif-doc-preview');
    preview.innerHTML = '<p class="text-[11px] text-gray-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Belge işleniyor...</p>';

    try {
        const base64 = await window.compressDocumentImage(file);
        document.getElementById('verif-doc-base64').value = base64;
        preview.innerHTML = `<img src="${base64}" class="w-full rounded-lg border border-gray-200 max-h-56 object-contain bg-white">`;
    } catch (err) {
        preview.innerHTML = `<p class="text-[11px] text-red-600">${escapeHtml(err.message)}</p>`;
        document.getElementById('verif-doc-base64').value = '';
        input.value = '';
    }
};

window.submitVerificationRequest = async function (e) {
    e.preventDefault();
    if (!window.currentUser) return;

    const type = document.getElementById('verif-type').value;
    const fullname = document.getElementById('verif-fullname').value.trim();
    const docNo = document.getElementById('verif-docno').value.trim();
    const note = document.getElementById('verif-note').value.trim();
    const doc = document.getElementById('verif-doc-base64').value;

    if (!type || !fullname) {
        window.showToast("Lütfen belge türünü ve ad soyadınızı girin.", "warning");
        return;
    }
    if (!doc) {
        window.showToast("Lütfen belgenizin görselini yükleyin.", "warning");
        return;
    }
    const consentBox = document.getElementById('verif-consent');
    if (consentBox && !consentBox.checked) {
        window.showToast("Başvuru için belgenizin incelenmesine açık rıza vermeniz gerekiyor.", "warning");
        return;
    }

    const btn = document.getElementById('verif-submit-btn');
    btn.disabled = true;
    btn.innerText = "Gönderiliyor...";

    try {
        await update(ref(db, 'verifications/' + window.currentUser.uid), {
            uid: window.currentUser.uid,
            type: type,
            fullname: fullname,
            docNo: docNo || null,
            note: note || null,
            docImage: doc,
            consentAt: Date.now(),
            email: window.currentUser.email,
            phone: window.userExtraData.phone || null,
            username: window.userExtraData.username || window.currentUser.displayName || null,
            status: window.VERIFICATION_STATUS.PENDING,
            submittedAt: Date.now(),
            rejectReason: null
        });

        window.showToast("✅ Doğrulama başvurunuz alındı. İncelendikten sonra bilgilendirileceksiniz.", "success");
        window.closeVerificationModal();
        window.openAccountModal();
        window.switchAccountTab('verification');
    } catch (err) {
        console.error('Doğrulama başvurusu gönderilemedi:', err);
        const mesaj = window.isPermissionError(err)
            ? "Başvuru kaydedilemedi: Firebase kuralları /verifications düğümüne yazma izni vermiyor."
            : "Başvuru gönderilemedi: " + (err && err.message ? err.message : 'Bilinmeyen hata');
        window.showToast(mesaj, "error");
    } finally {
        btn.disabled = false;
        btn.innerText = "Başvuruyu Gönder";
    }
};

/* ------------------------------- YÖNETİCİ TARAFI ------------------------------- */

window.openAdminPanel = async function () {
    if (!window.isCurrentUserAdmin()) {
        window.showToast("Bu alana erişim yetkiniz yok.", "error");
        return;
    }
    document.getElementById('admin-modal').classList.remove('hidden');
    window.startAdminListeners();
    window.switchAdminTab(window.adminActiveTab || 'verifications');
    await Promise.all([window.loadAdminVerifications(), window.loadAdminReports(), window.loadAdminDisputes()]);
};

window.closeAdminPanel = function () {
    document.getElementById('admin-modal').classList.add('hidden');
};

window.switchAdminTab = function (tab) {
    window.adminActiveTab = (['reports', 'disputes'].indexOf(tab) !== -1) ? tab : 'verifications';

    ['verifications', 'reports', 'disputes'].forEach(t => {
        const pane = document.getElementById('admin-tab-' + t);
        const btn = document.getElementById('admin-tab-btn-' + t);
        const isActive = (t === window.adminActiveTab);
        if (pane) pane.classList.toggle('hidden', !isActive);
        if (btn) {
            btn.classList.toggle('border-lux-dark', isActive);
            btn.classList.toggle('text-lux-dark', isActive);
            btn.classList.toggle('border-transparent', !isActive);
            btn.classList.toggle('text-gray-500', !isActive);
        }
    });

    window.refreshAdminRulesWarning();
};

/* Canlı dinleyici yanında tek seferlik okuma: panel açılır açılmaz
   (ya da "Yenile" düğmesiyle) veriyi tazeler, izin hatasını netleştirir. */
window.loadAdminVerifications = async function (showToastOnError) {
    const list = document.getElementById('admin-verif-list');
    if (!list) return;
    if (!(window.adminVerificationList || []).length) {
        list.innerHTML = '<p class="text-xs text-gray-400">Yükleniyor...</p>';
    }

    try {
        const snap = await get(ref(db, 'verifications'));
        const data = snap.val() || {};
        window.adminVerificationList = Object.keys(data).map(uid => Object.assign({ uid: uid }, data[uid]));
        window.adminVerifError = null;
    } catch (err) {
        console.error('Doğrulama başvuruları okunamadı:', err);
        window.adminVerifError = err;
        if (showToastOnError) window.showToast("Başvurular okunamadı — Firebase kural izni gerekiyor.", "error");
    }

    window.renderAdminVerifications();
    window.updateAdminBadge();
    window.refreshAdminRulesWarning();
};

window.loadAdminReports = async function (showToastOnError) {
    const list = document.getElementById('admin-report-list');
    if (!list) return;
    if (!(window.adminReportList || []).length) {
        list.innerHTML = '<p class="text-xs text-gray-400">Yükleniyor...</p>';
    }

    try {
        const snap = await get(ref(db, 'reports'));
        const data = snap.val() || {};
        window.adminReportList = Object.keys(data).map(id => Object.assign({ id: id }, data[id]));
        window.adminReportError = null;
    } catch (err) {
        console.error('İlan şikâyetleri okunamadı:', err);
        window.adminReportError = err;
        if (showToastOnError) window.showToast("Şikâyetler okunamadı — Firebase kural izni gerekiyor.", "error");
    }

    window.renderAdminReports();
    window.updateAdminBadge();
    window.refreshAdminRulesWarning();
};

window.renderAdminVerifications = function () {
    const list = document.getElementById('admin-verif-list');
    const filterEl = document.getElementById('admin-verif-filter');
    if (!list) return;

    const filter = filterEl ? filterEl.value : window.VERIFICATION_STATUS.PENDING;
    let items = window.adminVerificationList || [];
    if (filter) items = items.filter(x => (x.status || '') === filter);
    items.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));

    const countEl = document.getElementById('admin-verif-count');
    const pending = window.getAdminPendingVerificationCount();
    if (countEl) countEl.innerText = `${pending} bekleyen başvuru · toplam ${(window.adminVerificationList || []).length}`;

    list.innerHTML = '';

    if (window.adminVerifError) {
        list.innerHTML = window.buildAdminErrorBox('Başvurular okunamadı.', '/verifications', window.adminVerifError);
        return;
    }

    if (items.length === 0) {
        list.innerHTML = '<p class="text-xs text-gray-400 italic py-4 text-center">Bu durumda başvuru yok.</p>';
        return;
    }

    items.forEach(v => {
        const t = window.VERIFICATION_TYPES[v.type] || {};
        const renk = v.status === window.VERIFICATION_STATUS.APPROVED ? 'emerald'
            : (v.status === window.VERIFICATION_STATUS.REJECTED ? 'red' : 'amber');
        const row = document.createElement('div');
        row.className = `bg-white border border-${renk}-200 rounded-xl p-3 mb-2`;
        row.innerHTML = `
            <div class="flex justify-between items-start gap-2 flex-wrap">
                <div class="min-w-0">
                    <span class="font-bold text-lux-dark text-xs block">${escapeHtml(v.fullname || v.username || 'İsimsiz')}</span>
                    <span class="text-[10px] text-gray-500 block">${escapeHtml(t.docName || v.type || '-')}</span>
                    <span class="text-[10px] text-gray-400 block">${escapeHtml(v.email || '')} ${v.phone ? '· ' + escapeHtml(v.phone) : ''}</span>
                </div>
                <span class="text-[9px] font-bold px-2 py-1 rounded bg-${renk}-100 text-${renk}-800 whitespace-nowrap">${escapeHtml(v.status || '-')}</span>
            </div>
            <div class="flex gap-1.5 mt-2">
                <button onclick="window.openVerificationReview('${escapeHtml(v.uid)}')" class="flex-1 bg-lux-dark hover:bg-lux-olive text-white font-bold py-1.5 rounded-lg text-[11px] transition">
                    <i class="fa-solid fa-file-magnifying-glass mr-1"></i> Belgeyi İncele
                </button>
            </div>
        `;
        list.appendChild(row);
    });
};

/* Yönetici listelerinde gösterilen hata kutusu: izin hatası ile diğer hataları ayırır */
window.buildAdminErrorBox = function (baslik, dugum, err) {
    const izinHatasi = window.isPermissionError(err);
    const detay = (err && err.message) ? String(err.message) : '';

    if (!izinHatasi) {
        return `<div class="bg-amber-50 border border-amber-200 text-amber-800 text-[11px] p-3 rounded-lg leading-relaxed">
            <b>${escapeHtml(baslik)}</b> Bağlantı hatası olabilir, lütfen "Yenile" ile tekrar deneyin.
            ${detay ? '<span class="block mt-1 text-[10px] text-amber-700">' + escapeHtml(detay) + '</span>' : ''}
        </div>`;
    }

    return `<div class="bg-red-50 border border-red-200 text-red-700 text-[11px] p-3 rounded-lg leading-relaxed">
        <b>${escapeHtml(baslik)}</b> Firebase kurallarında <b>${escapeHtml(dugum)}</b> düğümü için yönetici okuma izni tanımlı değil.
        Realtime Database'de okuma izni, okunan yolun kendisinde ya da bir üst düğümünde tanımlanmalıdır.
        <button onclick="window.openAdminRulesHelp()" class="block mt-2 bg-red-600 hover:bg-red-700 text-white font-bold px-3 py-1.5 rounded-lg text-[11px] transition">
            <i class="fa-solid fa-wrench mr-1"></i> Gerekli kuralları göster ve kopyala
        </button>
    </div>`;
};

/* ------------------------------- YÖNETİCİ: İLAN ŞİKÂYETLERİ ------------------------------- */

window.getReportStatusStyle = function (status) {
    switch (status) {
        case window.REPORT_STATUS.RESOLVED:  return { box: 'border-emerald-200', chip: 'bg-emerald-100 text-emerald-800' };
        case window.REPORT_STATUS.REVIEWING: return { box: 'border-amber-200',   chip: 'bg-amber-100 text-amber-800' };
        case window.REPORT_STATUS.DISMISSED: return { box: 'border-gray-200',    chip: 'bg-gray-100 text-gray-600' };
        default:                             return { box: 'border-red-200',     chip: 'bg-red-100 text-red-800' };
    }
};

window.renderAdminReports = function () {
    const list = document.getElementById('admin-report-list');
    const filterEl = document.getElementById('admin-report-filter');
    if (!list) return;

    const filter = filterEl ? filterEl.value : window.REPORT_STATUS.NEW;
    let items = (window.adminReportList || []).slice();
    if (filter) items = items.filter(r => window.getReportStatus(r) === filter);
    items.sort((a, b) => (b.date || 0) - (a.date || 0));

    const countEl = document.getElementById('admin-report-count');
    if (countEl) {
        countEl.innerText = `${window.getAdminNewReportCount()} yeni şikâyet · toplam ${(window.adminReportList || []).length}`;
    }

    list.innerHTML = '';

    if (window.adminReportError) {
        list.innerHTML = window.buildAdminErrorBox('Şikâyetler okunamadı.', '/reports', window.adminReportError);
        return;
    }

    if (items.length === 0) {
        list.innerHTML = '<p class="text-xs text-gray-400 italic py-4 text-center">Bu durumda şikâyet yok.</p>';
        return;
    }

    items.forEach(r => {
        const status = window.getReportStatus(r);
        const style = window.getReportStatusStyle(status);
        const baslik = r.listingTitle || 'İlan (başlık kaydedilmemiş)';
        const row = document.createElement('div');
        row.className = `bg-white border ${style.box} rounded-xl p-3 mb-2`;
        row.innerHTML = `
            <div class="flex justify-between items-start gap-2 flex-wrap">
                <div class="min-w-0">
                    <span class="font-bold text-lux-dark text-xs block line-clamp-1">${escapeHtml(baslik)}</span>
                    <span class="text-[10px] text-red-700 font-semibold block"><i class="fa-solid fa-flag mr-1"></i>${escapeHtml(r.reason || 'Neden belirtilmemiş')}</span>
                    <span class="text-[10px] text-gray-500 block">Bildiren: ${escapeHtml(r.reporterName || r.reporterEmail || r.reporterUid || '-')}</span>
                    <span class="text-[10px] text-gray-400 block">${escapeHtml(getTimeAgo(r.date))}${r.listingOwnerName ? ' · İlan sahibi: ' + escapeHtml(r.listingOwnerName) : ''}</span>
                </div>
                <span class="text-[9px] font-bold px-2 py-1 rounded ${style.chip} whitespace-nowrap">${escapeHtml(status)}</span>
            </div>
            ${r.note ? `<p class="text-[10px] text-gray-600 bg-lux-bg/40 border border-gray-200 rounded-lg p-2 mt-2 line-clamp-2">${escapeHtml(r.note)}</p>` : ''}
            <div class="flex gap-1.5 mt-2">
                <button onclick="window.openReportReview('${escapeHtml(r.id)}')" class="flex-1 bg-lux-dark hover:bg-lux-olive text-white font-bold py-1.5 rounded-lg text-[11px] transition">
                    <i class="fa-solid fa-gavel mr-1"></i> Şikâyeti İncele
                </button>
            </div>
        `;
        list.appendChild(row);
    });
};

window.openReportReview = async function (reportId) {
    const r = (window.adminReportList || []).find(x => x.id === reportId);
    if (!r) return;
    window.activeReportId = reportId;

    const status = window.getReportStatus(r);
    document.getElementById('report-review-listing').innerText = r.listingTitle || 'İlan (başlık kaydedilmemiş)';
    document.getElementById('report-review-reason').innerText = r.reason || 'Neden belirtilmemiş';
    document.getElementById('report-review-meta').innerText =
        `Bildiren: ${r.reporterName || r.reporterEmail || r.reporterUid || '-'}` +
        `${r.reporterPhone ? ' · ' + r.reporterPhone : ''}` +
        `${r.date ? ' · ' + new Date(r.date).toLocaleString('tr-TR') : ''}`;
    document.getElementById('report-review-note').innerText = r.note || 'Ek not girilmemiş.';
    document.getElementById('report-review-status').innerText = status;
    document.getElementById('report-admin-note').value = r.adminNote || '';

    const box = document.getElementById('report-review-listing-box');
    box.innerHTML = '<span class="text-[11px] text-gray-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i>İlan bilgisi yükleniyor...</span>';
    document.getElementById('report-review-modal').classList.remove('hidden');

    let listing = null;
    if (r.listingId) {
        try {
            const snap = await get(ref(db, 'listings/' + r.listingId));
            listing = snap.exists() ? snap.val() : null;
        } catch (err) {
            console.warn('Şikâyet edilen ilan okunamadı:', err);
        }
    }

    if (window.activeReportId !== reportId) return;   // arada başka kayda geçildiyse yazma

    if (!listing) {
        box.innerHTML = `<span class="text-[11px] text-gray-500">
            Bu ilan veritabanında bulunamadı (silinmiş olabilir).
            ${r.listingTitle ? '<br>Kayıtlı başlık: <b>' + escapeHtml(r.listingTitle) + '</b>' : ''}
            ${r.listingOwnerName ? '<br>İlan sahibi: <b>' + escapeHtml(r.listingOwnerName) + '</b>' : ''}
        </span>`;
        const rmBtn = document.getElementById('report-remove-listing-btn');
        if (rmBtn) rmBtn.classList.add('hidden');
        return;
    }

    const rmBtn = document.getElementById('report-remove-listing-btn');
    if (rmBtn) rmBtn.classList.remove('hidden');

    box.innerHTML = `
        <div class="flex gap-2 items-start">
            <img src="${escapeHtml(window.listingThumb(listing))}" loading="lazy" class="w-16 h-16 rounded-lg object-cover border border-gray-200 bg-lux-bg/40 shrink-0">
            <div class="min-w-0">
                <span class="font-bold text-lux-dark text-xs block line-clamp-2">${escapeHtml(listing.title || '-')}</span>
                <span class="text-[10px] text-gray-500 block">${escapeHtml(listing.seller || '-')} · ${escapeHtml(window.getListingPlaceText(listing))}</span>
                <span class="text-[10px] text-emerald-700 font-bold block">${escapeHtml(String(listing.price ?? '-'))} TL ${escapeHtml(listing.unit || '')}</span>
                <span class="text-[10px] text-gray-400 block">${escapeHtml(listing.phone || '')} ${listing.userEmail ? '· ' + escapeHtml(listing.userEmail) : ''}</span>
            </div>
        </div>`;
};

window.closeReportReview = function () {
    document.getElementById('report-review-modal').classList.add('hidden');
    window.activeReportId = null;
};

/* Şikâyeti karara bağlar (İnceleniyor / İşlem Yapıldı / Reddedildi) */
window.setReportStatus = async function (status, extra, silent) {
    const id = window.activeReportId;
    if (!id || !window.isCurrentUserAdmin()) return false;

    const noteEl = document.getElementById('report-admin-note');
    const payload = Object.assign({
        status: status,
        adminNote: noteEl && noteEl.value.trim() ? noteEl.value.trim() : null,
        reviewedBy: window.currentUser.uid,
        reviewedAt: Date.now()
    }, extra || {});

    const local = (window.adminReportList || []).find(x => x.id === id);
    const prevStatus = local ? local.status : null;

    try {
        await update(ref(db, 'reports/' + id), payload);
        if (local) Object.assign(local, payload);
        // Karar verilince şikâyet edene ve ilan sahibine gelen kutusu bildirimi
        if (local && prevStatus !== status &&
            (status === window.REPORT_STATUS.RESOLVED || status === window.REPORT_STATUS.DISMISSED)) {
            await window.notifyReportResult(local);
        }
        if (!silent) window.showToast('Şikâyet durumu güncellendi: ' + status, 'success');
        window.closeReportReview();
        window.renderAdminReports();
        window.updateAdminBadge();
        return true;
    } catch (err) {
        console.error('Şikâyet güncellenemedi:', err);
        window.showToast('Şikâyet güncellenemedi: ' + (err && err.message ? err.message : ''), 'error');
        return false;
    }
};

/* Şikâyet haklı bulunduğunda ilanı kaldırır ve kaydı kapatır */
window.adminRemoveReportedListing = async function () {
    const id = window.activeReportId;
    const r = (window.adminReportList || []).find(x => x.id === id);
    if (!id || !r || !window.isCurrentUserAdmin()) return;
    if (!r.listingId) {
        window.showToast('Bu şikâyette ilan kimliği kayıtlı değil.', 'warning');
        return;
    }
    if (!confirm('Şikâyet edilen ilan kalıcı olarak kaldırılsın mı?')) return;

    const btn = document.getElementById('report-remove-listing-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Kaldırılıyor...'; }

    try {
        const removedSnap = await get(ref(db, 'listings/' + r.listingId));
        const removed = removedSnap.val() || {};
        await remove(ref(db, 'listings/' + r.listingId));
        window.deleteListingPhotos(r.listingId, removed);
        await window.setReportStatus(window.REPORT_STATUS.RESOLVED, { listingRemoved: true }, true);
        window.showToast('İlan kaldırıldı ve şikâyet kapatıldı.', 'success');
    } catch (err) {
        console.error(err);
        window.showToast('İlan kaldırılamadı: ' + (err && err.message ? err.message : ''), 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-trash mr-1"></i> İlanı Kaldır ve Şikâyeti Kapat'; }
    }
};

/* ------------------------------- YÖNETİCİ: SORUN BİLDİRİMLERİ ------------------------------- */

window.loadAdminDisputes = async function (showToastOnError) {
    const list = document.getElementById('admin-dispute-list');
    if (!list) return;
    if (!(window.adminDisputeList || []).length) {
        list.innerHTML = '<p class="text-xs text-gray-400">Yükleniyor...</p>';
    }

    try {
        const snap = await get(ref(db, 'disputes'));
        const data = snap.val() || {};
        window.adminDisputeList = Object.keys(data).map(id => Object.assign({ id: id }, data[id]));
        window.adminDisputeError = null;
    } catch (err) {
        console.error('Sorun bildirimleri okunamadı:', err);
        window.adminDisputeError = err;
        if (showToastOnError) window.showToast("Sorun bildirimleri okunamadı — Firebase kural izni gerekiyor.", "error");
    }

    window.renderAdminDisputes();
    window.updateAdminBadge();
    window.refreshAdminRulesWarning();
};

window.getDisputeStatusStyle = function (status) {
    switch (status) {
        case window.DISPUTE_STATUS.RESOLVED:  return { box: 'border-emerald-200', chip: 'bg-emerald-100 text-emerald-800' };
        case window.DISPUTE_STATUS.DISMISSED: return { box: 'border-gray-200',    chip: 'bg-gray-100 text-gray-600' };
        default:                              return { box: 'border-red-200',     chip: 'bg-red-100 text-red-800' };
    }
};

window.renderAdminDisputes = function () {
    const list = document.getElementById('admin-dispute-list');
    const filterEl = document.getElementById('admin-dispute-filter');
    if (!list) return;

    const filter = filterEl ? filterEl.value : window.DISPUTE_STATUS.OPEN;
    let items = (window.adminDisputeList || []).slice();
    if (filter) items = items.filter(d => window.getDisputeStatus(d) === filter);
    items.sort((a, b) => (b.date || 0) - (a.date || 0));

    const countEl = document.getElementById('admin-dispute-count');
    if (countEl) {
        countEl.innerText = `${window.getAdminOpenDisputeCount()} açık bildirim · toplam ${(window.adminDisputeList || []).length}`;
    }

    list.innerHTML = '';

    if (window.adminDisputeError) {
        list.innerHTML = window.buildAdminErrorBox('Sorun bildirimleri okunamadı.', '/disputes', window.adminDisputeError);
        return;
    }

    if (items.length === 0) {
        list.innerHTML = '<p class="text-xs text-gray-400 italic py-4 text-center">Bu durumda bildirim yok.</p>';
        return;
    }

    items.forEach(d => {
        const status = window.getDisputeStatus(d);
        const style = window.getDisputeStatusStyle(status);
        const row = document.createElement('div');
        row.className = `bg-white border ${style.box} rounded-xl p-3 mb-2`;
        row.innerHTML = `
            <div class="flex justify-between items-start gap-2 flex-wrap">
                <div class="min-w-0">
                    <span class="font-bold text-lux-dark text-xs block line-clamp-1">${escapeHtml(d.contextTitle || 'Genel bildirim')}</span>
                    <span class="text-[10px] text-red-700 font-semibold block"><i class="fa-solid fa-shield-halved mr-1"></i>${escapeHtml(d.reason || 'Neden belirtilmemiş')}</span>
                    <span class="text-[10px] text-gray-500 block">Bildiren: ${escapeHtml(d.reporterName || d.reporterEmail || d.reporterUid || '-')}${d.counterpartyName ? ' · Karşı taraf: ' + escapeHtml(d.counterpartyName) : ''}</span>
                    <span class="text-[10px] text-gray-400 block">${escapeHtml(getTimeAgo(d.date))}</span>
                </div>
                <span class="text-[9px] font-bold px-2 py-1 rounded ${style.chip} whitespace-nowrap">${escapeHtml(status)}</span>
            </div>
            ${d.desc ? `<p class="text-[10px] text-gray-600 bg-lux-bg/40 border border-gray-200 rounded-lg p-2 mt-2 line-clamp-2">${escapeHtml(d.desc)}</p>` : ''}
            <div class="flex gap-1.5 mt-2">
                <button onclick="window.openDisputeReview('${escapeHtml(d.id)}')" class="flex-1 bg-lux-dark hover:bg-lux-olive text-white font-bold py-1.5 rounded-lg text-[11px] transition">
                    <i class="fa-solid fa-gavel mr-1"></i> Bildirimi İncele
                </button>
            </div>
        `;
        list.appendChild(row);
    });
};

window.openDisputeReview = function (disputeId) {
    const d = (window.adminDisputeList || []).find(x => x.id === disputeId);
    if (!d) return;
    window.activeAdminDisputeId = disputeId;

    document.getElementById('dispute-review-context').innerText = d.contextTitle || 'Genel bildirim';
    document.getElementById('dispute-review-reason').innerText = d.reason || 'Neden belirtilmemiş';
    document.getElementById('dispute-review-meta').innerText =
        `${d.reporterEmail || ''}${d.reporterPhone ? ' · ' + d.reporterPhone : ''}` +
        `${d.date ? ' · ' + new Date(d.date).toLocaleString('tr-TR') : ''}`;
    document.getElementById('dispute-review-desc').innerText = d.desc || 'Açıklama girilmemiş.';
    document.getElementById('dispute-review-status').innerText = window.getDisputeStatus(d);
    document.getElementById('dispute-admin-note').value = d.adminNote || '';
    document.getElementById('dispute-review-parties').innerHTML =
        `<span class="block"><b>Bildiren:</b> ${escapeHtml(d.reporterName || '-')} ${d.reporterEmail ? '· ' + escapeHtml(d.reporterEmail) : ''}</span>` +
        `<span class="block"><b>Karşı taraf:</b> ${escapeHtml(d.counterpartyName || '-')}</span>` +
        (d.dealId ? `<span class="block text-gray-400">İşlem kimliği: ${escapeHtml(d.dealId)}</span>` : '');

    document.getElementById('dispute-review-modal').classList.remove('hidden');
};

window.closeDisputeReview = function () {
    document.getElementById('dispute-review-modal').classList.add('hidden');
    window.activeAdminDisputeId = null;
};

window.setDisputeStatus = async function (status) {
    const id = window.activeAdminDisputeId;
    if (!id || !window.isCurrentUserAdmin()) return;

    const noteEl = document.getElementById('dispute-admin-note');
    const payload = {
        status: status,
        adminNote: noteEl && noteEl.value.trim() ? noteEl.value.trim() : null,
        reviewedBy: window.currentUser.uid,
        reviewedAt: Date.now()
    };

    const local = (window.adminDisputeList || []).find(x => x.id === id);
    const prevStatus = local ? local.status : null;

    try {
        await update(ref(db, 'disputes/' + id), payload);
        if (local) Object.assign(local, payload);
        // Karar verilince bildirene ve karşı tarafa gelen kutusu bildirimi
        if (local && prevStatus !== status &&
            (status === window.DISPUTE_STATUS.RESOLVED || status === window.DISPUTE_STATUS.DISMISSED)) {
            await window.notifyDisputeResult(local);
        }
        window.showToast('Sorun bildirimi güncellendi: ' + status, 'success');
        window.closeDisputeReview();
        window.renderAdminDisputes();
        window.updateAdminBadge();
    } catch (err) {
        console.error('Sorun bildirimi güncellenemedi:', err);
        window.showToast('Bildirim güncellenemedi: ' + (err && err.message ? err.message : ''), 'error');
    }
};

/* ------------------------------- YÖNETİCİ: FIREBASE KURAL YARDIMCISI ------------------------------- */

/* Kural dosyası okunamazsa gösterilecek asgari kural örneği */
window.ORONTES_FALLBACK_RULES = [
    '{',
    '  "rules": {',
    '    "verifications": {',
    '      ".read": "auth != null && (root.child(\'admins\').child(auth.uid).exists() || auth.token.email === \'orontesdestek@gmail.com\')",',
    '      "$uid": {',
    '        ".read": "auth != null && (auth.uid === $uid || root.child(\'admins\').child(auth.uid).exists() || auth.token.email === \'orontesdestek@gmail.com\')",',
    '        ".write": "auth != null && (auth.uid === $uid || root.child(\'admins\').child(auth.uid).exists() || auth.token.email === \'orontesdestek@gmail.com\')"',
    '      }',
    '    },',
    '    "reports": {',
    '      ".read": "auth != null && (root.child(\'admins\').child(auth.uid).exists() || auth.token.email === \'orontesdestek@gmail.com\')",',
    '      "$reportId": {',
    '        ".write": "auth != null"',
    '      }',
    '    },',
    '    "disputes": {',
    '      ".read": "auth != null && (root.child(\'admins\').child(auth.uid).exists() || auth.token.email === \'orontesdestek@gmail.com\')",',
    '      "$disputeId": {',
    '        ".write": "auth != null"',
    '      }',
    '    }',
    '  }',
    '}',
    '',
    '// NOT: Bu yalnızca yönetici okuması gereken düğümlerin kuralıdır.',
    '// Projedeki database.rules.json dosyası tüm düğümleri kapsar.'
].join('\n');

window.adminRulesText = null;

window.openAdminRulesHelp = async function () {
    const modal = document.getElementById('admin-rules-modal');
    const pre = document.getElementById('admin-rules-text');
    if (!modal || !pre) return;

    modal.classList.remove('hidden');

    if (window.adminRulesText) {
        pre.textContent = window.adminRulesText;
        return;
    }

    pre.textContent = 'Kural dosyası yükleniyor...';
    try {
        const res = await fetch('database.rules.json', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        window.adminRulesText = await res.text();
    } catch (err) {
        console.warn('database.rules.json okunamadı, asgari kural gösteriliyor:', err);
        window.adminRulesText = window.ORONTES_FALLBACK_RULES;
    }
    pre.textContent = window.adminRulesText;
};

window.closeAdminRulesHelp = function () {
    const modal = document.getElementById('admin-rules-modal');
    if (modal) modal.classList.add('hidden');
};

window.copyAdminRules = async function () {
    const text = window.adminRulesText || window.ORONTES_FALLBACK_RULES;
    const basarili = 'Kurallar kopyalandı. Firebase Console → Realtime Database → Rules alanına yapıştırıp Publish deyin.';

    try {
        await navigator.clipboard.writeText(text);
        window.showToast(basarili, 'success');
        return;
    } catch (err) { /* aşağıdaki yedek yönteme geç */ }

    try {
        const tmp = document.createElement('textarea');
        tmp.value = text;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        const ok = document.execCommand('copy');
        tmp.remove();
        window.showToast(ok ? basarili : 'Kopyalanamadı. Aşağıdaki kuralları elle seçip kopyalayın.', ok ? 'success' : 'warning');
    } catch (err) {
        window.showToast('Kopyalanamadı. Aşağıdaki kuralları elle seçip kopyalayın.', 'warning');
    }
};

/* İzin hatası varsa panelin üstünde uyarı şeridini gösterir */
window.refreshAdminRulesWarning = function () {
    const box = document.getElementById('admin-rules-warning');
    const txt = document.getElementById('admin-rules-warning-text');
    if (!box || !txt) return;

    const eksik = [];
    if (window.isPermissionError(window.adminVerifError)) eksik.push('/verifications (doğrulama başvuruları)');
    if (window.isPermissionError(window.adminReportError)) eksik.push('/reports (ilan şikâyetleri)');
    if (window.isPermissionError(window.adminDisputeError)) eksik.push('/disputes (sorun bildirimleri)');

    if (!eksik.length) {
        box.classList.add('hidden');
        return;
    }

    txt.innerHTML = 'Yönetici hesabı şu düğümleri okuyamıyor: <b>' + escapeHtml(eksik.join(', ')) + '</b>. ' +
        'Firebase Realtime Database kurallarında bu düğümler için yöneticiye okuma izni tanımlanmalıdır ' +
        '(izin, okunan yolun kendisinde ya da bir üst düğümünde tanımlı olmalıdır).';
    box.classList.remove('hidden');
};

window.openVerificationReview = function (uid) {
    const v = (window.adminVerificationList || []).find(x => x.uid === uid);
    if (!v) return;
    window.activeReviewUid = uid;

    const t = window.VERIFICATION_TYPES[v.type] || {};
    document.getElementById('review-name').innerText = v.fullname || v.username || 'İsimsiz';
    document.getElementById('review-type').innerText = t.docName || v.type || '-';
    document.getElementById('review-meta').innerText =
        `${v.email || ''}${v.phone ? ' · ' + v.phone : ''}${v.docNo ? ' · Belge No: ' + v.docNo : ''}`;
    document.getElementById('review-note').innerText = v.note || 'Ek not girilmemiş.';
    document.getElementById('review-status').innerText = v.status || '-';

    const img = document.getElementById('review-doc-img');
    img.src = v.docImage || '';
    img.classList.toggle('hidden', !v.docImage);
    document.getElementById('review-qr-result').innerHTML =
        '<span class="text-[11px] text-gray-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Karekod taranıyor...</span>';

    document.getElementById('review-reject-reason').value = '';
    document.getElementById('verification-review-modal').classList.remove('hidden');

    // Belgedeki karekodu otomatik oku (inceleme bitmişse görsel silinmiştir)
    if (v.docImage) setTimeout(() => window.scanDocumentQr(v.docImage), 250);
    else document.getElementById('review-qr-result').innerHTML =
        '<span class="text-[11px] text-gray-400">Belge görseli inceleme tamamlandığı için silindi (KVKK).</span>';
};

window.closeVerificationReview = function () {
    document.getElementById('verification-review-modal').classList.add('hidden');
    window.activeReviewUid = null;
};

/* Belge görselindeki karekodu okur ve e-Devlet doğrulama bağlantısını gösterir */
window.scanDocumentQr = function (dataUrl) {
    const out = document.getElementById('review-qr-result');
    if (!out) return;

    if (typeof jsQR === 'undefined') {
        out.innerHTML = '<span class="text-[11px] text-gray-400">Karekod okuyucu yüklenemedi. Belgeyi görsel olarak inceleyebilirsiniz.</span>';
        return;
    }
    if (!dataUrl) {
        out.innerHTML = '<span class="text-[11px] text-gray-400">Belge görseli yok.</span>';
        return;
    }

    const img = new Image();
    img.onload = function () {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imgData.data, imgData.width, imgData.height);

            if (code && code.data) {
                const val = String(code.data);
                const isUrl = /^https?:\/\//i.test(val);
                out.innerHTML = `
                    <div class="bg-emerald-50 border border-emerald-300 rounded-lg p-2.5">
                        <span class="text-[10px] font-bold text-emerald-900 block mb-1"><i class="fa-solid fa-qrcode mr-1"></i>Karekod okundu</span>
                        ${isUrl
                            ? `<a href="${escapeHtml(val)}" target="_blank" rel="noopener" class="text-[11px] text-emerald-800 underline break-all font-semibold">${escapeHtml(val)}</a>
                               <p class="text-[10px] text-emerald-700 mt-1">Bağlantıyı açıp e-Devlet üzerinden teyit edin.</p>`
                            : `<span class="text-[11px] text-emerald-800 break-all">${escapeHtml(val)}</span>`}
                    </div>`;
            } else {
                out.innerHTML = `
                    <div class="bg-amber-50 border border-amber-300 rounded-lg p-2.5">
                        <span class="text-[10px] font-bold text-amber-900 block"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Karekod okunamadı</span>
                        <p class="text-[10px] text-amber-800 mt-0.5">Belgeyi gözle inceleyin veya belge numarasıyla
                        <a href="https://www.turkiye.gov.tr/belge-dogrulama" target="_blank" rel="noopener" class="underline font-semibold">e-Devlet Belge Doğrulama</a>
                        sayfasından teyit edin.</p>
                    </div>`;
            }
        } catch (err) {
            out.innerHTML = '<span class="text-[11px] text-red-500">Karekod taranırken hata oluştu.</span>';
        }
    };
    img.onerror = function () {
        out.innerHTML = '<span class="text-[11px] text-red-500">Belge görseli yüklenemedi.</span>';
    };
    img.src = dataUrl;
};

window.approveVerification = async function () {
    const uid = window.activeReviewUid;
    const v = (window.adminVerificationList || []).find(x => x.uid === uid);
    if (!uid || !v || !window.isCurrentUserAdmin()) return;

    const btn = document.getElementById('review-approve-btn');
    btn.disabled = true;
    btn.innerText = "Onaylanıyor...";

    const t = window.VERIFICATION_TYPES[v.type] || {};
    const now = Date.now();

    try {
        await update(ref(db, 'verifications/' + uid), {
            status: window.VERIFICATION_STATUS.APPROVED,
            approvedAt: now,
            docImage: null,   // KVKK: inceleme bitince belge görseli silinir
            reviewedBy: window.currentUser.uid,
            rejectReason: null
        });
        // Herkese açık dizin — rozetlerin görünmesi için
        await update(ref(db, 'verifiedProducers/' + uid), {
            type: v.type,
            label: t.label || 'Doğrulanmış Üretici',
            approvedAt: now
        });

        window.showToast("✅ Üretici doğrulandı, rozeti aktif edildi.", "success");
        window.closeVerificationReview();
        await window.loadAdminVerifications();
    } catch (err) {
        console.error(err);
        window.showToast("Onaylanamadı: " + (err && err.message ? err.message : ''), "error");
    } finally {
        btn.disabled = false;
        btn.innerText = "Onayla ve Rozeti Ver";
    }
};

window.rejectVerification = async function () {
    const uid = window.activeReviewUid;
    if (!uid || !window.isCurrentUserAdmin()) return;

    const reason = document.getElementById('review-reject-reason').value.trim();
    if (!reason) {
        window.showToast("Lütfen red gerekçesini yazın (üreticiye gösterilecek).", "warning");
        return;
    }

    const btn = document.getElementById('review-reject-btn');
    btn.disabled = true;
    btn.innerText = "Kaydediliyor...";

    try {
        await update(ref(db, 'verifications/' + uid), {
            status: window.VERIFICATION_STATUS.REJECTED,
            rejectReason: reason,
            docImage: null,   // KVKK: inceleme bitince belge görseli silinir
            reviewedBy: window.currentUser.uid,
            reviewedAt: Date.now()
        });
        try { await remove(ref(db, 'verifiedProducers/' + uid)); } catch (e) {}

        window.showToast("Başvuru reddedildi ve üreticiye gerekçe iletildi.", "success");
        window.closeVerificationReview();
        await window.loadAdminVerifications();
    } catch (err) {
        window.showToast("İşlem başarısız: " + (err && err.message ? err.message : ''), "error");
    } finally {
        btn.disabled = false;
        btn.innerText = "Reddet";
    }
};

/* Onaylı bir üreticinin rozetini geri alma */
window.revokeVerification = async function () {
    const uid = window.activeReviewUid;
    if (!uid || !window.isCurrentUserAdmin()) return;
    if (!confirm("Bu üreticinin doğrulama rozeti kaldırılsın mı?")) return;

    try {
        await remove(ref(db, 'verifiedProducers/' + uid));
        await update(ref(db, 'verifications/' + uid), {
            status: window.VERIFICATION_STATUS.REJECTED,
            rejectReason: 'Rozet yönetici tarafından geri alındı.',
            reviewedBy: window.currentUser.uid,
            reviewedAt: Date.now()
        });
        window.showToast("Rozet geri alındı.", "success");
        window.closeVerificationReview();
        await window.loadAdminVerifications();
    } catch (err) {
        window.showToast("İşlem başarısız: " + err.message, "error");
    }
};

/* ------------------------------- BAŞLATMA ------------------------------- */

window.startVerifiedProducersListener();

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => window.refreshAdminButton());
} else {
    window.refreshAdminButton();
}

/* =========================================================================================
   ORONTES — MODÜL 7: SADE İLAN ROZETLERİ + "SADECE DOĞRULANMIŞ ÜRETİCİLER" FİLTRESİ
   • İlan özellikleri görselin üstünden kartın beyaz bilgi alanına, sade çipler olarak taşındı
   • Görselin üzerinde yalnızca doğrulanmış üretici rozeti kalır
   • Filtre çubuğunda "Sadece Doğrulanmış Üreticiler" anahtarı
   ========================================================================================= */

/* İlan özelliklerini kartın beyaz alanında sade çipler olarak üretir.
   Uyarı niteliğindekiler (Acil, Hatay Dışı) hafif kırmızı tonda; diğerleri sitenin nötr tonunda.
   Tüm metinler sabittir (kullanıcı girdisi içermez). */
window.getListingChipsHtml = function (item) {
    if (!item) return '';
    const chips = [];
    const chip = function (icon, text, warn) {
        const cls = warn
            ? 'bg-red-50 text-red-700 border-red-200'
            : 'bg-lux-bg/70 text-lux-olive border-gray-200';
        return '<span class="inline-flex items-center gap-1 text-[9px] font-semibold px-1.5 py-0.5 rounded-md border ' + cls + '">' +
            '<i class="fa-solid ' + icon + ' text-[8px] opacity-80"></i><span>' + text + '</span></span>';
    };

    if (item.isUrgent) chips.push(chip('fa-bolt', 'Acil', true));
    if (item.outsideHatay) chips.push(chip('fa-triangle-exclamation', 'Hatay Dışı', true));
    if (item.listingType === 'hizmet') chips.push(chip('fa-screwdriver-wrench', 'Hizmet'));
    if (item.listingType === 'el_yapimi') chips.push(chip('fa-palette', 'El Yapımı'));
    if (item.businessType === 'Toptancı' && item.listingType !== 'hizmet') chips.push(chip('fa-warehouse', 'Toptancı'));
    if (item.isCustomizable) chips.push(chip('fa-wand-magic-sparkles', 'Sipariş Üzerine'));
    if (item.harvestDate) chips.push(chip('fa-seedling', 'Ön Sipariş'));
    if (item.acceptsSubscription) chips.push(chip('fa-rotate', 'Düzenli Sipariş'));
    if (item.producerStory || item.videoUrl) chips.push(chip('fa-book-open', 'Üretici Hikayesi'));

    if (!chips.length) return '';
    return '<div class="flex flex-wrap gap-1 mt-2">' + chips.join('') + '</div>';
};

/* ------------------------------- DOĞRULANMIŞ ÜRETİCİ FİLTRESİ ------------------------------- */

window.verifiedOnlyFilter = false;

window.renderVerifiedToggle = function () {
    const btn = document.getElementById('verified-only-btn');
    const icon = document.getElementById('verified-only-icon');
    if (!btn) return;
    const on = !!window.verifiedOnlyFilter;
    btn.className = on
        ? 'inline-flex items-center gap-1.5 bg-lux-dark text-lux-gold border border-lux-dark px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition'
        : 'inline-flex items-center gap-1.5 bg-white text-gray-600 border border-gray-200 hover:border-lux-gold hover:text-lux-dark px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (icon) icon.className = on ? 'fa-solid fa-circle-check' : 'fa-regular fa-circle';
};

window.toggleVerifiedOnly = function () {
    window.verifiedOnlyFilter = !window.verifiedOnlyFilter;
    window.renderVerifiedToggle();
    if (typeof window.executeLocalFilters === 'function') window.executeLocalFilters();
};

/* =====================================================================
   İYİLEŞTİRMELER (2026.12.20)
   1 Konuşarak yazma · 2 Stok bitti · 3 Eski ilan hatırlatması · 4 Taslak
   5 Karttan WhatsApp · 6 Boş aramada alım talebi · 7 Ortalama fiyat
   8 Yükleniyor kartları · 9 Ana ekrana ekle · 10 Büyük yazı
   ===================================================================== */

window.waPhone = function (phone) {
    let p = String(phone || '').replace(/[^0-9]/g, '');
    if (p.startsWith('90') && p.length === 12) p = p.substring(2);
    if (p.startsWith('0')) p = p.substring(1);
    return p.length === 10 ? p : '';
};

/* ---- 5) Karttan doğrudan WhatsApp ---- */
window.getCardWhatsAppHtml = function (item) {
    if (!item || item.soldOut || item.listingType === 'hizmet') return '';
    const p = window.waPhone(item.phone);
    if (!p) return '';
    const msg = `Merhaba ${item.seller || ''}, Orontes'teki "${item.title || ''}" ilanınız hakkında görüşmek istiyorum.`;
    return `<a href="https://wa.me/90${p}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener"
        data-contact-kind="ilan" data-contact-id="${escapeHtml(item.id)}" data-contact-category="${escapeHtml(item.category || '')}"
        title="WhatsApp'tan yaz" aria-label="WhatsApp'tan yaz"
        class="w-8 h-8 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center text-sm transition"><i class="fa-brands fa-whatsapp"></i></a>`;
};

/* ---- 6) Boş aramada alım talebi ---- */
window.openBuyRequestFromSearch = function () {
    const q = (document.getElementById('search-input') || {}).value || '';
    const cat = (document.getElementById('category-filter') || {}).value || '';
    window.openBuyRequestForm();
    if (!window.currentUser) return;
    setTimeout(() => {
        const t = document.getElementById('br-title');
        if (t && q.trim() && !t.value) t.value = q.trim() + ' arıyorum';
        const c = document.getElementById('br-category');
        if (c && cat) { c.value = cat; }
    }, 50);
};

/* ---- 8) Yükleniyor kartları ---- */
window.renderListingSkeleton = function (grid) {
    grid = grid || document.getElementById('listings-grid');
    if (!grid) return;
    let html = '';
    for (let i = 0; i < 6; i++) {
        html += `<div class="bg-white rounded-2xl overflow-hidden border border-gray-200/70" aria-hidden="true">
            <div class="h-44 skeleton-box"></div>
            <div class="p-3.5 space-y-2">
                <div class="h-2.5 w-1/3 skeleton-box rounded"></div>
                <div class="h-3.5 w-4/5 skeleton-box rounded"></div>
                <div class="h-2.5 w-1/2 skeleton-box rounded"></div>
                <div class="h-5 w-1/4 skeleton-box rounded mt-3"></div>
            </div></div>`;
    }
    grid.innerHTML = html;
    if (!window._skeletonTimer) {
        window._skeletonTimer = setTimeout(() => {
            if (window.listingsLoaded) return;
            const g = document.getElementById('listings-grid');
            if (g && g.querySelector('.skeleton-box')) {
                g.innerHTML = `<div class="col-span-full text-center py-14 bg-white rounded-2xl border border-gray-200 text-gray-500 text-xs px-4">
                    İlanlar yüklenemedi. İnternet bağlantını kontrol et.
                    <button onclick="location.reload()" class="block mx-auto mt-3 bg-lux-dark text-white font-bold px-4 py-2 rounded-xl text-xs">Sayfayı Yenile</button></div>`;
            }
        }, 20000);
    }
};
if (!window.listingsLoaded) window.renderListingSkeleton();

/* ---- 2) Stok bitti ---- */
window.toggleSoldOut = async function (id) {
    const item = window.findListing(id);
    if (!item || !window.currentUser || item.uid !== window.currentUser.uid) {
        window.showToast('Bu işlem sadece ilan sahibi tarafından yapılabilir.', 'error');
        return;
    }
    const next = !item.soldOut;
    try {
        await update(ref(db, 'listings/' + id), { soldOut: next, confirmedAt: Date.now() });
        item.soldOut = next; item.confirmedAt = Date.now();
        if (window.extraListings[id]) { window.extraListings[id].soldOut = next; window.extraListings[id].confirmedAt = item.confirmedAt; }
        window.showToast(next ? 'İlan "Stok bitti" olarak işaretlendi. İstediğinde tekrar stoğa alabilirsin.' : 'İlan tekrar stokta olarak gösteriliyor.', 'success');
        if (typeof window.renderMyListingsTab === 'function') window.renderMyListingsTab();
        if (window.activeListingId === id && !document.getElementById('detail-modal').classList.contains('hidden')) openDetailModal(id);
        window.executeLocalFilters();
    } catch (err) {
        window.showToast('İşlem yapılamadı. İnternet bağlantını kontrol edip tekrar dene.', 'error');
    }
};

/* ---- 3) Eski ilan hatırlatması ---- */
window.STALE_LISTING_DAYS = 30;
window.listingAgeDays = function (item) {
    const last = Math.max(Number(item.date) || 0, Number(item.confirmedAt) || 0);
    return last ? Math.floor((Date.now() - last) / 86400000) : 0;
};
window.getStaleNoticeHtml = function (item) {
    if (!item || item.soldOut) return '';
    const days = window.listingAgeDays(item);
    if (days < window.STALE_LISTING_DAYS) return '';
    return `<span class="block mt-1 text-[10px] text-amber-700 font-semibold">⏰ ${days} gündür güncellenmedi. Hâlâ geçerli mi?
        <button onclick="window.confirmListingStillValid('${escapeHtml(item.id)}')" class="ml-1 bg-amber-100 hover:bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded">✔ Evet</button>
        <button onclick="window.toggleSoldOut('${escapeHtml(item.id)}')" class="ml-0.5 bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded">Stok bitti</button></span>`;
};
window.confirmListingStillValid = async function (id) {
    const item = window.findListing(id);
    if (!item || !window.currentUser || item.uid !== window.currentUser.uid) return;
    try {
        const now = Date.now();
        await update(ref(db, 'listings/' + id), { confirmedAt: now });
        item.confirmedAt = now;
        if (window.extraListings[id]) window.extraListings[id].confirmedAt = now;
        window.showToast('Teşekkürler! İlan güncel olarak işaretlendi.', 'success');
        if (typeof window.renderMyListingsTab === 'function') window.renderMyListingsTab();
    } catch (err) {
        window.showToast('İşlem yapılamadı. Tekrar dene.', 'error');
    }
};
window.checkStaleListings = async function () {
    if (!window.currentUser) return;
    const key = 'orontes_stale_check_' + window.currentUser.uid;
    const today = new Date().toISOString().slice(0, 10);
    try { if (localStorage.getItem(key) === today) return; } catch (e) {}
    const mine = await window.fetchMyListings();
    const stale = (mine || []).filter(l => !l.soldOut && window.listingAgeDays(l) >= window.STALE_LISTING_DAYS);
    try { localStorage.setItem(key, today); } catch (e) {}
    if (stale.length === 1) {
        const it = stale[0];
        window.showToast(`"${it.title}" ilanın ${window.listingAgeDays(it)} gündür güncellenmedi. Hâlâ geçerli mi?`, 'warning', {
            onClick: () => openDetailModal(it.id), actionText: 'İlana git →', title: 'İlanı aç', duration: 12000
        });
    } else if (stale.length > 1) {
        window.showToast(`${stale.length} ilanın ${window.STALE_LISTING_DAYS} günden uzun süredir güncellenmedi. Hâlâ geçerliler mi?`, 'warning', {
            onClick: () => { openAccountModal(); switchAccountTab('listings'); }, actionText: 'İlanlarıma git →', title: 'İlanlarımı aç', duration: 12000
        });
    }
};

/* ---- 7) Ortalama fiyat ---- */
window.HATAY_PLACE_WORDS = ['antakya','iskenderun','arsuz','dörtyol','dortyol','erzin','payas','belen','kırıkhan','kirikhan','reyhanlı','reyhanli','kumlu','hassa','altınözü','altinozu','yayladağı','yayladagi','samandağ','samandag','defne','harbiye','hatay','köy','koy','ev','yapımı','yapimi','taze','doğal','dogal','organik','satılık','satilik','yerli','yeşil','yesil','kırmızı','kirmizi','sofralık','sofralik','kışlık','kislik','katkısız','katkisiz','naturel','natürel','soğuk','soguk','sıkım','sikim','dalından','dalindan','güneşte','guneste','kurutulmuş','kurutulmus','pilavlık','pilavlik','toptan','kalite','kaliteli','adet','paket','kilo','kiloluk','hakiki','gerçek','gercek','orijinal'];
window.normalizeProductTitle = function (title) {
    return String(title || '').toLocaleLowerCase('tr-TR')
        .replace(/[^a-zçğıöşü0-9 ]/g, ' ')
        .replace(/zeytin\s+yağ/g, 'zeytinyağ');
};
window.titleStems = function (title) {
    return window.normalizeProductTitle(title).split(/\s+/)
        .filter(w => w.length >= 4 && !/^\d+$/.test(w) && !window.HATAY_PLACE_WORDS.includes(w))
        .map(w => w.slice(0, 5));
};
window.getAveragePriceInfo = function (item) {
    if (!item || item.listingType === 'hizmet') return null;
    const stems = window.titleStems(item.title);
    if (!stems.length) return null;
    const unit = String(item.unit || '').toLocaleLowerCase('tr-TR');
    const pool = {};
    (window.listings || []).concat(Object.values(window.extraListings || {})).forEach(l => { pool[l.id] = l; });
    const similar = Object.values(pool).filter(l => l.id !== item.id && !l.soldOut
        && l.category === item.category
        && String(l.unit || '').toLocaleLowerCase('tr-TR') === unit
        && Number(l.price) > 0
        && window.titleStems(l.title).some(st => stems.includes(st)));
    if (similar.length < 2) return null;
    const avg = similar.reduce((sum, l) => sum + Number(l.price), 0) / similar.length;
    return { count: similar.length, avg: (avg >= 100 ? Math.round(avg) : Math.round(avg * 10) / 10).toLocaleString('tr-TR'), unit: item.unit || '' };
};

/* Canlı Piyasa Endeksi için ürün bazında ortalama fiyatlar (en az 2 ilanı olan ürünler) */
window.getMarketAverages = function (limit) {
    const items = (window.listings || []).filter(l => !l.soldOut && l.listingType !== 'hizmet' && Number(l.price) > 0);
    const keyOf = (l, st) => `${st}|${String(l.unit || '').toLocaleLowerCase('tr-TR')}|${l.category || ''}`;
    const counts = {};
    items.forEach(l => [...new Set(window.titleStems(l.title))].forEach(st => { const k = keyOf(l, st); counts[k] = (counts[k] || 0) + 1; }));
    const groups = {};
    items.forEach(l => {
        const stems = [...new Set(window.titleStems(l.title))];
        if (!stems.length) return;
        let best = null;
        stems.forEach(st => { const k = keyOf(l, st); if (!best || counts[k] > counts[best]) best = k; });
        if (counts[best] < 2) return;
        (groups[best] = groups[best] || []).push(l);
    });
    const result = Object.entries(groups).filter(([, ls]) => ls.length >= 2).map(([k, ls]) => {
        const st = k.split('|')[0];
        const words = {};
        ls.forEach(l => window.normalizeProductTitle(l.title).split(/\s+/)
            .filter(w => w.startsWith(st)).forEach(w => { words[w] = (words[w] || 0) + 1; }));
        const word = Object.keys(words).sort((a, b) => (words[b] - words[a]) || (a.length - b.length))[0] || st;
        const avg = ls.reduce((sum, l) => sum + Number(l.price), 0) / ls.length;
        return {
            name: word.charAt(0).toLocaleUpperCase('tr-TR') + word.slice(1),
            searchWord: word,
            category: ls[0].category,
            unit: ls[0].unit || '',
            count: ls.length,
            avg: (avg >= 100 ? Math.round(avg) : Math.round(avg * 10) / 10).toLocaleString('tr-TR')
        };
    }).sort((a, b) => b.count - a.count);
    return typeof limit === 'number' ? result.slice(0, limit) : result;
};
window.searchMarketProduct = function (word) {
    const input = document.getElementById('search-input');
    if (input) input.value = word;
    const cat = document.getElementById('category-filter');
    if (cat && cat.value) { cat.value = ''; window.filterListings(); } else { window.executeLocalFilters(); }
    window.goToSection('listings-main');
};

window.renderDetailImprovements = function (item) {
    const titleEl = document.getElementById('detail-title');
    // Stok bitti rozeti
    let badge = document.getElementById('detail-soldout-badge');
    if (!badge && titleEl) {
        badge = document.createElement('div');
        badge.id = 'detail-soldout-badge';
        badge.className = 'hidden mt-1.5 inline-block bg-gray-800 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg';
        badge.textContent = '📦 Stok bitti — satıcı yeniden stoğa alana kadar satışta değil';
        titleEl.insertAdjacentElement('afterend', badge);
    }
    if (badge) badge.classList.toggle('hidden', !item.soldOut);

    // Ortalama fiyat
    let avgEl = document.getElementById('detail-avg-price');
    const priceEl = document.getElementById('detail-unit');
    if (!avgEl && priceEl) {
        avgEl = document.createElement('span');
        avgEl.id = 'detail-avg-price';
        avgEl.className = 'block text-[10px] text-lux-olive font-semibold mt-1 max-w-[150px] ml-auto leading-snug';
        priceEl.insertAdjacentElement('afterend', avgEl);
    }
    if (avgEl) {
        const info = window.getAveragePriceInfo(item);
        avgEl.textContent = info ? `📊 Sitedeki benzer ${info.count} ilanın ortalaması: ${info.avg} TL${info.unit ? ' / ' + info.unit : ''}` : '';
        avgEl.classList.toggle('hidden', !info);
    }

    // Sahibi için stok düğmesi
    let ownerBtn = document.getElementById('detail-soldout-toggle');
    const editBtn = document.getElementById('edit-btn');
    if (!ownerBtn && editBtn && editBtn.parentElement) {
        ownerBtn = document.createElement('button');
        ownerBtn.id = 'detail-soldout-toggle';
        ownerBtn.type = 'button';
        editBtn.parentElement.insertBefore(ownerBtn, editBtn);
    }
    if (ownerBtn) {
        const isOwner = !!(window.currentUser && item.uid === window.currentUser.uid);
        ownerBtn.classList.toggle('hidden', !isOwner);
        ownerBtn.className = `${isOwner ? '' : 'hidden '}${item.soldOut ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-200 text-gray-700'} px-2.5 py-1.5 rounded-lg font-semibold text-[11px] transition`;
        ownerBtn.textContent = item.soldOut ? '↩️ Stoğa al' : '📦 Stok bitti';
        ownerBtn.onclick = () => window.toggleSoldOut(item.id);
    }
};

/* ---- 4) İlan taslağı ---- */
window.LISTING_DRAFT_FIELDS = ['form-title', 'form-listing-type', 'form-category', 'form-price', 'form-unit', 'form-district', 'form-neighborhood', 'form-desc', 'form-producer-story', 'form-video-url', 'form-harvest-date', 'form-business-type', 'form-min-order'];
window.draftKey = function () { return window.currentUser ? 'orontes_draft_' + window.currentUser.uid : null; };
window.saveListingDraft = function () {
    const key = window.draftKey();
    const editEl = document.getElementById('edit-listing-id');
    if (!key || (editEl && editEl.value)) return;
    const data = {};
    let hasContent = false;
    window.LISTING_DRAFT_FIELDS.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        data[id] = el.value;
        if (['form-title', 'form-desc', 'form-price', 'form-producer-story'].includes(id) && String(el.value).trim()) hasContent = true;
    });
    try {
        if (hasContent) localStorage.setItem(key, JSON.stringify({ t: Date.now(), data }));
        else localStorage.removeItem(key);
    } catch (e) {}
};
window.restoreListingDraft = function () {
    const key = window.draftKey();
    if (!key) return;
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
    if (!draft || !draft.data) return;
    if (Date.now() - (draft.t || 0) > 14 * 86400000) { window.clearListingDraft(); return; }
    // Önce ilan türü ve kategori (kategori listesi türe göre değişiyor)
    const lt = document.getElementById('form-listing-type');
    if (lt && draft.data['form-listing-type']) { lt.value = draft.data['form-listing-type']; if (typeof window.filterCategoryOptions === 'function') window.filterCategoryOptions(); }
    window.LISTING_DRAFT_FIELDS.forEach(id => {
        if (id === 'form-listing-type') return;
        const el = document.getElementById(id);
        if (el && draft.data[id] !== undefined && draft.data[id] !== '') el.value = draft.data[id];
    });
    if (typeof window.toggleDynamicFields === 'function') window.toggleDynamicFields();
    window.showToast('Yarım kalan ilanın geri getirildi. İstemiyorsan formun altındaki "Taslağı sil" bağlantısını kullan.', 'success');
    const clr = document.getElementById('draft-clear-link');
    if (clr) clr.classList.remove('hidden');
};
window.clearListingDraft = function (resetForm) {
    const key = window.draftKey();
    try { if (key) localStorage.removeItem(key); } catch (e) {}
    const clr = document.getElementById('draft-clear-link');
    if (clr) clr.classList.add('hidden');
    if (resetForm) {
        ['form-title', 'form-price', 'form-desc', 'form-producer-story', 'form-video-url', 'form-neighborhood', 'form-min-order', 'form-harvest-date'].forEach(id => {
            const el = document.getElementById(id); if (el) el.value = '';
        });
        window.showToast('Taslak silindi.', 'success');
    }
};
(function setupDraftAutosave() {
    const form = document.getElementById('add-listing-form');
    if (!form) return;
    let t = null;
    const schedule = () => { clearTimeout(t); t = setTimeout(window.saveListingDraft, 600); };
    form.addEventListener('input', schedule);
    form.addEventListener('change', schedule);
})();

/* ---- 1) Konuşarak yazma ---- */
window.voiceRecognition = null;
window.toggleVoiceInput = function (targetId, btn) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
        const hint = document.getElementById('voice-fallback-hint');
        if (hint) hint.classList.remove('hidden');
        const ta = document.getElementById(targetId);
        if (ta) ta.focus();
        window.showToast('Telefon klavyesindeki 🎤 mikrofon tuşuyla konuşarak yazabilirsin.', 'warning');
        return;
    }
    if (window.voiceRecognition) { window.voiceRecognition.stop(); return; }
    const target = document.getElementById(targetId);
    if (!target) return;
    const rec = new SR();
    rec.lang = document.documentElement.lang === 'ar' ? 'ar-SA' : 'tr-TR';
    rec.continuous = true;
    rec.interimResults = false;
    const original = btn ? btn.innerHTML : '';
    rec.onstart = () => {
        if (btn) { btn.innerHTML = '<i class="fa-solid fa-circle text-red-500 animate-pulse"></i> Dinliyorum… bitirmek için bas'; btn.classList.add('ring-2', 'ring-red-300'); }
    };
    rec.onresult = (e) => {
        let text = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) text += e.results[i][0].transcript;
        }
        text = text.trim();
        if (!text) return;
        const sep = target.value && !/\s$/.test(target.value) ? ' ' : '';
        target.value = (target.value + sep + text.charAt(0).toLocaleUpperCase('tr-TR') + text.slice(1)).slice(0, 5000);
        target.dispatchEvent(new Event('input', { bubbles: true }));
    };
    rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') window.showToast('Mikrofon izni verilmedi. Tarayıcı ayarlarından mikrofona izin ver.', 'warning');
        else if (e.error !== 'aborted' && e.error !== 'no-speech') window.showToast('Ses anlaşılamadı, tekrar dene.', 'warning');
    };
    rec.onend = () => {
        window.voiceRecognition = null;
        if (btn) { btn.innerHTML = original; btn.classList.remove('ring-2', 'ring-red-300'); }
    };
    window.voiceRecognition = rec;
    try { rec.start(); } catch (err) { window.voiceRecognition = null; }
};

/* ---- 10) Büyük yazı ---- */
window.applyLargeText = function (on) {
    document.documentElement.classList.toggle('large-text', !!on);
    const b = document.getElementById('large-text-btn');
    if (b) { b.classList.toggle('bg-lux-gold', !!on); b.classList.toggle('text-lux-dark', !!on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    const lbl = document.getElementById('large-text-label');
    if (lbl) lbl.textContent = on ? 'Yazıyı Küçült' : 'Yazıyı Büyüt';
    if (b) b.title = b.ariaLabel = on ? 'Yazıları normal boyuta döndür' : 'Yazıları büyüt';
};
window.toggleLargeText = function () {
    const on = !document.documentElement.classList.contains('large-text');
    try { localStorage.setItem('orontes_large_text', on ? '1' : '0'); } catch (e) {}
    window.applyLargeText(on);
    window.showToast(on ? 'Büyük yazı açıldı.' : 'Normal yazı boyutuna dönüldü.', 'success');
};
try { if (localStorage.getItem('orontes_large_text') === '1') window.applyLargeText(true); } catch (e) {}

/* ---- 9) Ana ekrana ekle ---- */
(function setupInstallHint() {
    const standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (standalone) return;
    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; });

    let visits = 0;
    try {
        visits = Number(localStorage.getItem('orontes_visits') || 0) + 1;
        localStorage.setItem('orontes_visits', String(visits));
        if (localStorage.getItem('orontes_install_hint') === 'never') return;
        const later = Number(localStorage.getItem('orontes_install_hint_later') || 0);
        if (later && Date.now() - later < 7 * 86400000) return;
    } catch (e) { return; }
    if (visits < 2) return;

    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    setTimeout(() => {
        try { if (!localStorage.getItem('orontes_consent')) return; } catch (e) {}
        if (!isIOS && !deferredPrompt) return;
        if (document.documentElement.classList.contains('modal-open')) return;
        const box = document.createElement('div');
        box.id = 'install-hint';
        box.className = 'fixed left-3 right-3 sm:left-auto sm:right-4 sm:w-80 bottom-20 sm:bottom-4 z-[60] bg-white rounded-2xl shadow-2xl border border-lux-gold/40 p-3.5 text-xs';
        box.innerHTML = `<div class="flex items-start gap-2.5">
            <img src="icon-192.png" alt="" class="w-10 h-10 rounded-xl flex-shrink-0">
            <div class="flex-1">
                <p class="font-bold text-lux-dark mb-0.5">Orontes'i ana ekranına ekle</p>
                <p class="text-gray-600 leading-snug">${isIOS
                    ? 'Uygulama gibi tek dokunuşla açılır: alttaki <b>Paylaş</b> <i class="fa-solid fa-arrow-up-from-bracket"></i> düğmesine, sonra <b>"Ana Ekrana Ekle"</b>ye bas.'
                    : 'Uygulama gibi tek dokunuşla açılır, telefonunda yer kaplamaz.'}</p>
                <div class="flex gap-2 mt-2.5">
                    ${isIOS ? '' : '<button id="install-hint-add" class="bg-lux-dark text-white font-bold px-3 py-1.5 rounded-lg">Ekle</button>'}
                    <button id="install-hint-later" class="bg-lux-bg text-lux-dark font-semibold px-3 py-1.5 rounded-lg">Sonra</button>
                    <button id="install-hint-never" class="text-gray-400 px-2 py-1.5">Bir daha gösterme</button>
                </div>
            </div></div>`;
        document.body.appendChild(box);
        const close = () => box.remove();
        box.querySelector('#install-hint-later').onclick = () => { try { localStorage.setItem('orontes_install_hint_later', String(Date.now())); } catch (e) {} close(); };
        box.querySelector('#install-hint-never').onclick = () => { try { localStorage.setItem('orontes_install_hint', 'never'); } catch (e) {} close(); };
        const add = box.querySelector('#install-hint-add');
        if (add) add.onclick = async () => {
            close();
            if (!deferredPrompt) return;
            deferredPrompt.prompt();
            try { const r = await deferredPrompt.userChoice; if (r && r.outcome === 'accepted') localStorage.setItem('orontes_install_hint', 'never'); } catch (e) {}
            deferredPrompt = null;
        };
    }, 15000);
})();

/* ------------------------- AÇILIR PENCERE KAYDIRMA KİLİDİ -------------------------
   iPhone'da pencere (ilan detayı vb.) açıkken parmak hareketi arkadaki sayfayı kaydırıyordu.
   Herhangi bir tam ekran pencere açıkken sayfayı yerinde sabitler, kapanınca eski yerine döner. */
(function setupModalScrollLock() {
    let lockedY = 0;
    let locked = false;
    const overlays = () => Array.from(document.querySelectorAll('.fixed.inset-0'));
    const isOpen = el => !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';

    window.updateModalScrollLock = function () {
        const anyOpen = overlays().some(isOpen);
        if (anyOpen && !locked) {
            lockedY = window.scrollY || window.pageYOffset || 0;
            document.body.style.top = `-${lockedY}px`;
            document.documentElement.classList.add('modal-open');
            locked = true;
        } else if (!anyOpen && locked) {
            document.documentElement.classList.remove('modal-open');
            document.body.style.top = '';
            window.scrollTo(0, lockedY);
            locked = false;
        }
    };

    const start = () => {
        const obs = new MutationObserver(() => window.updateModalScrollLock());
        overlays().forEach(el => obs.observe(el, { attributes: true, attributeFilter: ['class', 'style'] }));
        window.updateModalScrollLock();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();

/* ------------------------------- ARAPÇA KARŞILIKLAR ------------------------------- */

if (window.I18N_TR2AR) {
    Object.assign(window.I18N_TR2AR, {
        "Örn: Kışlak Mahallesi / Karaali Köyü": "مثال: حي كيشلاك / قرية قره علي",
        "Gerçek Ad Soyad / Firma Ünvanı*": "الاسم الحقيقي الكامل / اسم الشركة*",
        "🏷️ İndirimli": "🏷️ مخفَّض",
        "📦 Stok bitti": "📦 نفد المخزون",
        "🤝 Alım Talebi Aç": "🤝 أنشئ طلب شراء",
        "Aradığını bulamadın mı? Alım talebi aç, üreticiler sana ulaşsın.": "لم تجد ما تبحث عنه؟ أنشئ طلب شراء وسيتواصل معك المنتجون.",
        "Konuşarak yaz — bas ve konuş, açıklama kendiliğinden yazılsın": "اكتب بالصوت — اضغط وتكلّم وسيُكتب الوصف تلقائياً",
        "Yazıyı Büyüt": "تكبير الخط",
        "Yazıyı Küçült": "تصغير الخط",
        "Taslağı sil": "احذف المسودة",
        "Acil": "عاجل",
        "Hatay Dışı": "خارج هاتاي",
        "Hizmet": "خدمة",
        "El Yapımı": "صناعة يدوية",
        "Toptancı": "تاجر جملة",
        "Sipariş Üzerine": "حسب الطلب",
        "Ön Sipariş": "حجز مسبق",
        "Düzenli Sipariş": "طلب دوري",
        "Üretici Hikayesi": "قصة المنتِج",
        "Doğrulanmış Üretici": "منتج موثّق",
        "ÇKS Onaylı Çiftçi": "مزارع موثّق بنظام ÇKS",
        "Ziraat Odası Onaylı Üretici": "منتج موثّق من غرفة الزراعة",
        "Sadece Doğrulanmış Üreticiler": "المنتجون الموثّقون فقط",
        "Bu kriterlere uyan doğrulanmış üretici ilanı bulunamadı.": "لا توجد إعلانات لمنتجين موثّقين بهذه المعايير.",
        "Tüm ilanları göster": "عرض كل الإعلانات",
        "Ücretsiz İlan · Sıfır Komisyon": "إعلان مجاني · بدون عمولة",
        "Doğrulanmış Üretici rozeti nedir?": "ما هي شارة المنتج الموثّق؟",
        "ÇKS belgesi veya Ziraat Odası faaliyet belgesi yönetim tarafından incelenip onaylanan üreticilere verilir. Filtredeki “Sadece Doğrulanmış Üreticiler” seçeneğiyle yalnızca bu üreticilerin ilanlarını görebilirsiniz.":
            "تُمنح للمنتجين الذين راجعت الإدارة ووافقت على شهادة نظام تسجيل المزارعين (ÇKS) أو شهادة نشاط غرفة الزراعة الخاصة بهم. ومن خيار “المنتجون الموثّقون فقط” في الفلاتر يمكنك عرض إعلانات هؤلاء المنتجين فقط."
    });
}

/* ------------------------------- BAŞLATMA ------------------------------- */

(function () {
    function modul7Baslat() {
        window.renderVerifiedToggle();
        // Sayfa Arapça açıldıysa yeni metinleri de hemen çevir
        if (window.currentLang === 'ar' && typeof window.translateDom === 'function') window.translateDom(document.body);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', modul7Baslat);
    else modul7Baslat();
})();

