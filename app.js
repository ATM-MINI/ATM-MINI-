(() => {
  "use strict";

  const BANK_CONFIGS = {
    BRI: {
      code: "BRI",
      logo: "BRI",
      name: "Bank BRI",
      title: "ATM MINI BRI",
      subtitle: "Bank Rakyat Indonesia • Layanan 24 Jam",
      cardTag: "BRITAMA DEBIT",
      cardDigits: 15,
      demoCard: "002101001234501",
      sampleCard: "0021 0100 1234 501",
      network: "MASTERCARD",
      legalName: "PT BANK RAKYAT INDONESIA (PERSERO) TBK",
      terminal: "TERMINAL ATM-BRI-0412 • ONLINE 24 JAM",
      support: "Hubungi Call Center BRI 14017 / 1500017",
    },
    BCA: {
      code: "BCA",
      logo: "BCA",
      name: "Bank BCA",
      title: "ATM MINI BCA",
      subtitle: "Bank Central Asia • Perbankan Digital",
      cardTag: "PASPOR BCA",
      cardDigits: 10,
      demoCard: "5289102938",
      sampleCard: "5289 1029 38",
      network: "GPN",
      legalName: "PT BANK CENTRAL ASIA TBK",
      terminal: "TERMINAL ATM-BCA-0821 • ONLINE 24 JAM",
      support: "Hubungi Halo BCA 1500888 untuk bantuan",
    },
    MANDIRI: {
      code: "MANDIRI",
      logo: "MDR",
      name: "Bank Mandiri",
      title: "ATM MINI MANDIRI",
      subtitle: "Bank Mandiri • Terdepan, Terpercaya",
      cardTag: "MANDIRI DEBIT",
      cardDigits: 13,
      demoCard: "1320012345678",
      sampleCard: "1320 0123 4567 8",
      network: "VISA",
      legalName: "PT BANK MANDIRI (PERSERO) TBK",
      terminal: "TERMINAL ATM-MDR-0319 • ONLINE 24 JAM",
      support: "Hubungi Mandiri Call 14000 untuk bantuan",
    },
    BNI: {
      code: "BNI",
      logo: "BNI",
      name: "Bank BNI",
      title: "ATM MINI BNI",
      subtitle: "Bank Negara Indonesia • Melayani Negeri",
      cardTag: "BNI TAPLUS",
      cardDigits: 10,
      demoCard: "0194567890",
      sampleCard: "0194 5678 90",
      network: "MASTERCARD",
      legalName: "PT BANK NEGARA INDONESIA (PERSERO) TBK",
      terminal: "TERMINAL ATM-BNI-0654 • ONLINE 24 JAM",
      support: "Hubungi BNI Call 1500046 untuk bantuan",
    },
    BSI: {
      code: "BSI",
      logo: "BSI",
      name: "Bank BSI",
      title: "ATM MINI BSI",
      subtitle: "Bank Syariah Indonesia • Sahabat Finansial",
      cardTag: "BSI HASANAH",
      cardDigits: 10,
      demoCard: "7110234567",
      sampleCard: "7110 2345 67",
      network: "GPN SYARIAH",
      legalName: "PT BANK SYARIAH INDONESIA TBK",
      terminal: "TERMINAL ATM-BSI-0907 • ONLINE 24 JAM",
      support: "Hubungi BSI Call 14040 untuk bantuan",
    },
  };

  const IDLE_TIMEOUT_SECONDS = 5 * 60;

  const state = {
    selectedBank: null,
    authenticated: false,
    balance: 0,
    hideBalance: false,
    rawCardNumber: "",
    formattedCardNumber: "",
    maskedCard: "",
    holderName: "",
    accountBankCode: "BCA",
    mutations: [],
    notifications: [],
    seenNotifIds: new Set(),
    pollTimer: null,
    idleDeadline: 0,
    idleTimerInterval: null,
    lastServerPingAt: 0,
    isLoggingOut: false,
    lastCreatedAccount: null,
    soundEnabled: true,
    activeWelcomeField: "card",
    audioCtx: null,
  };

  // --- Web Audio API ATM Sound Synthesizer ---
  function getAudioCtx() {
    if (!state.soundEnabled) return null;
    if (!state.audioCtx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) state.audioCtx = new AudioContext();
    }
    if (state.audioCtx && state.audioCtx.state === "suspended") {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function playTone(freq, duration, type = "sine", volume = 0.08, delay = 0) {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playClick() {
    playTone(1180, 0.055, "triangle", 0.08);
  }

  function playSuccess() {
    playTone(880, 0.09, "sine", 0.08, 0);
    playTone(1318.5, 0.14, "sine", 0.09, 0.09);
  }

  function playError() {
    playTone(230, 0.12, "sawtooth", 0.07, 0);
    playTone(190, 0.16, "sawtooth", 0.07, 0.14);
  }

  function playPrint() {
    for (let i = 0; i < 4; i++) {
      playTone(620 + i * 70, 0.04, "square", 0.03, i * 0.055);
    }
  }

  // --- Bank Theme Application ---
  function applyBankTheme(bankCode) {
    const cfg = BANK_CONFIGS[bankCode];
    const screen = document.getElementById("atm-screen");
    if (!cfg) {
      state.selectedBank = null;
      screen.setAttribute("data-bank", "DEFAULT");
      document.getElementById("header-bank-logo").textContent = "ATM";
      document.getElementById("header-bank-title").textContent = "ATM MINI MULTI-BANK";
      document.getElementById("header-bank-subtitle").textContent = "Silakan pilih bank untuk memulai transaksi";
      document.getElementById("hardware-terminal-label").textContent = "TERMINAL ATM MULTI-BANK • ONLINE 24 JAM";
      document.getElementById("footer-support-text").textContent = "Layanan Simulasi ATM Multi-Bank 24 Jam";
      return;
    }

    state.selectedBank = cfg.code;
    screen.setAttribute("data-bank", cfg.code);
    document.getElementById("header-bank-logo").textContent = cfg.logo;
    document.getElementById("header-bank-title").textContent = cfg.title;
    document.getElementById("header-bank-subtitle").textContent = cfg.subtitle;
    document.getElementById("card-bank-tag").textContent = cfg.cardTag;
    document.getElementById("card-digit-badge").textContent = `${cfg.cardDigits} DIGIT`;
    document.getElementById("card-network-badge").textContent = cfg.network;
    document.getElementById("login-card-label").textContent = `Nomor Kartu ${cfg.code} (${cfg.cardDigits} Digit)`;
    document.getElementById("login-card-input").placeholder = `Contoh: ${cfg.sampleCard}`;
    document.getElementById("welcome-bank-heading").textContent = `Selamat Datang di ${cfg.title}`;
    document.getElementById("welcome-bank-desc").innerHTML =
      `Masukkan <strong>${cfg.cardDigits} digit nomor kartu ${cfg.code}</strong> dan <strong>6 digit PIN</strong> Anda untuk memulai transaksi.`;
    document.getElementById("hardware-terminal-label").textContent = cfg.terminal;
    document.getElementById("footer-support-text").textContent = cfg.support;

    const cardEl = document.getElementById("login-card-input");
    updateCardPreview(cardEl ? cardEl.value : "");
  }

  async function selectBank(bankCode) {
    if (!BANK_CONFIGS[bankCode]) return;
    applyBankTheme(bankCode);
    localStorage.setItem("atm_selected_bank", bankCode);

    try {
      await fetch("/api/bank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bank: bankCode }),
      });
    } catch (_) {
      // Theme still applies immediately on client
    }

    playSuccess();
    if (state.authenticated) {
      showView("menu");
    } else {
      showView("welcome");
      const savedCard = (localStorage.getItem("atm_last_card") || "").replace(/\D/g, "");
      if ([10, 13, 15, 16].includes(savedCard.length)) {
        const cardEl = document.getElementById("login-card-input");
        cardEl.value = formatCardInput(savedCard);
        updateCardPreview(savedCard);
        syncCardLockStatus(savedCard);
      }
    }
  }

  // --- Formatters ---
  function formatRupiah(num) {
    const val = Number(num) || 0;
    return "Rp " + val.toLocaleString("id-ID");
  }

  function formatCardInput(raw) {
    const digits = raw.replace(/\D/g, "").slice(0, 16);
    return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
  }

  function getActiveCardDigitCount() {
    const cfg = BANK_CONFIGS[state.selectedBank];
    return cfg ? cfg.cardDigits : 10;
  }

  function buildCardDots(cleanDigits, minSlots) {
    const total = Math.max(minSlots, cleanDigits.length);
    let preview = "";
    for (let i = 0; i < total; i++) {
      if (i > 0 && i % 4 === 0) preview += " ";
      preview += cleanDigits[i] ? cleanDigits[i] : "•";
    }
    return preview;
  }

  function updateCardPreview(rawDigits) {
    const clean = (rawDigits || "").replace(/\D/g, "").slice(0, 16);
    const targetDigits = getActiveCardDigitCount();
    const el = document.getElementById("card-preview-digits");
    if (el) el.textContent = buildCardDots(clean, targetDigits);
  }

  function updateRegisterCardPreview() {
    const bankSel = document.getElementById("reg-bank-select");
    const nameInput = document.getElementById("reg-name-input");
    const regCardInput = document.getElementById("reg-card-input");
    if (!bankSel) return;
    const bankCode = bankSel.value || "BCA";
    const cfg = BANK_CONFIGS[bankCode] || BANK_CONFIGS.BCA;
    const visual = document.getElementById("reg-card-visual");
    if (visual) visual.setAttribute("data-card-bank", cfg.code);
    document.getElementById("reg-card-bank-tag").textContent = cfg.cardTag;
    document.getElementById("reg-card-digit-badge").textContent = `${cfg.cardDigits} DIGIT`;
    document.getElementById("reg-card-network-badge").textContent = cfg.network;

    const regCardLabel = document.getElementById("reg-card-label");
    if (regCardLabel) {
      regCardLabel.textContent = `Nomor Kartu ${cfg.code} (${cfg.cardDigits} Digit)`;
    }
    let cleanCard = "";
    if (regCardInput) {
      cleanCard = regCardInput.value.replace(/\D/g, "").slice(0, cfg.cardDigits);
      regCardInput.value = formatCardInput(cleanCard);
      regCardInput.placeholder = `Ketik ${cfg.cardDigits} digit atau kosongkan untuk otomatis`;
    }
    document.getElementById("reg-card-preview-digits").textContent = buildCardDots(cleanCard, cfg.cardDigits);
    const cleanName = (nameInput && nameInput.value ? nameInput.value.trim().toUpperCase() : "") || "NAMA ANDA";
    document.getElementById("reg-holder-preview").textContent = cleanName;
  }

  function copyTextToClipboard(text) {
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return Promise.resolve(ok);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  function updatePinDots(pinVal) {
    const dots = document.querySelectorAll("#login-pin-dots span");
    dots.forEach((dot, idx) => {
      dot.classList.toggle("filled", idx < pinVal.length);
    });
  }

  // --- Real-Time Clock ---
  function updateClock() {
    const now = new Date();
    const days = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
    const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    const pad = (n) => String(n).padStart(2, "0");

    const dateStr = `${days[now.getDay()]}, ${pad(now.getDate())} ${months[now.getMonth()]} ${now.getFullYear()}`;
    const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} WIB`;

    document.getElementById("clock-date").textContent = dateStr;
    document.getElementById("clock-time").textContent = timeStr;
  }

  // --- UI Alerts & Navigation ---
  function showAlert(title, message, isSuccess = false) {
    const box = document.getElementById("global-alert");
    document.getElementById("global-alert-title").textContent = title;
    document.getElementById("global-alert-msg").textContent = message;
    document.getElementById("global-alert-icon").textContent = isSuccess ? "✅" : "⚠️";
    box.classList.toggle("success", isSuccess);
    box.classList.remove("hidden");
  }

  function hideAlert() {
    document.getElementById("global-alert").classList.add("hidden");
  }

  function showView(viewName) {
    hideAlert();
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add("active");

    const cancelBtn = document.getElementById("bank-select-cancel-btn");
    if (cancelBtn) {
      cancelBtn.classList.toggle("hidden", !state.authenticated);
    }
  }

  function syncBalanceUI() {
    const formatted = formatRupiah(state.balance);
    document.getElementById("hdr-balance").textContent = state.hideBalance ? "Rp ••••••••" : formatted;
    document.getElementById("bal-amount-hero").textContent = formatted;
    document.getElementById("withdraw-preview-hint").textContent = `Saldo tersedia: ${formatted}`;
  }

  function syncSessionUI() {
    const sessionBar = document.getElementById("session-bar");
    const cardSlot = document.getElementById("card-slot-indicator");

    if (state.authenticated) {
      sessionBar.classList.remove("hidden");
      cardSlot.classList.add("active");
      document.getElementById("hdr-holder-name").textContent = state.holderName;
      document.getElementById("hdr-masked-card").textContent = state.maskedCard;
      document.getElementById("bal-masked-card").textContent = state.maskedCard;
      const dashCardLabel = document.getElementById("dash-card-number-label");
      if (dashCardLabel) {
        const len = state.rawCardNumber ? state.rawCardNumber.length : 0;
        dashCardLabel.textContent = `Kartu ${state.accountBankCode}: ${state.formattedCardNumber || state.maskedCard} (${len} Digit)`;
      }
      syncBalanceUI();
    } else {
      sessionBar.classList.add("hidden");
      cardSlot.classList.remove("active");
    }
  }

  function renderDashboardRecent(mutations) {
    const listEl = document.getElementById("dashboard-recent-list");
    if (!listEl) return;
    const recent = (mutations || []).slice(0, 5);
    if (!recent.length) {
      listEl.innerHTML = '<div class="dash-empty-tx">Belum ada riwayat transaksi.</div>';
      return;
    }
    listEl.innerHTML = recent
      .map((tx) => {
        const isCredit = tx.direction === "credit";
        const sign = isCredit ? "+" : "-";
        const cls = isCredit ? "amount-credit" : "amount-debit";
        const detail = tx.target_account ? ` • ${tx.target_account}` : "";
        return `
          <div class="dash-tx-item">
            <div class="dash-tx-meta">
              <strong>${tx.tx_type}</strong>
              <small>${tx.created_at}${detail}</small>
            </div>
            <span class="${cls}">${sign} ${formatRupiah(tx.amount)}</span>
          </div>
        `;
      })
      .join("");
  }

  function renderIncomingNotifications(notifications) {
    state.notifications = notifications || [];
    const box = document.getElementById("incoming-notif-box");
    const list = document.getElementById("incoming-notif-list");
    if (!box || !list) return;

    if (!state.notifications.length) {
      box.classList.add("hidden");
      list.innerHTML = "";
      return;
    }

    box.classList.remove("hidden");
    list.innerHTML = state.notifications
      .map(
        (n) => `
        <div class="incoming-notif-item">
          <span>💸 ${n.message}</span>
          <small>${n.created_at}</small>
        </div>
      `
      )
      .join("");
  }

  function startNotificationPolling() {
    stopNotificationPolling();
    state.pollTimer = setInterval(async () => {
      if (!state.authenticated) return;
      try {
        const { ok, data } = await apiFetch("/api/notifications");
        if (!ok) return;
        const incoming = data.notifications || [];
        let hasBrandNew = false;
        incoming.forEach((n) => {
          if (!state.seenNotifIds.has(n.id)) {
            state.seenNotifIds.add(n.id);
            hasBrandNew = true;
          }
        });
        state.balance = data.balance;
        syncBalanceUI();
        renderMutationsTable(data.mutations);
        renderIncomingNotifications(incoming);
        if (hasBrandNew && incoming.length) {
          playSuccess();
          showAlert("Transfer Masuk!", incoming[0].message, true);
        }
      } catch (_) {
        // Silent polling retry
      }
    }, 4000);
  }

  function stopNotificationPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function renderMutationsTable(mutations) {
    state.mutations = mutations || [];
    renderDashboardRecent(state.mutations);
    const tbody = document.getElementById("mutations-tbody");
    document.getElementById("mutation-count-badge").textContent = `${state.mutations.length} Transaksi`;

    if (!state.mutations.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty-state">Belum ada riwayat transaksi.</td></tr>';
      return;
    }

    tbody.innerHTML = state.mutations
      .map((tx) => {
        const isCredit = tx.direction === "credit";
        const sign = isCredit ? "+" : "-";
        const cls = isCredit ? "amount-credit" : "amount-debit";
        const targetInfo = tx.target_account ? `<span class="tx-sub">${isCredit ? "" : "Ke: "}${tx.target_account}</span>` : "";
        return `
          <tr>
            <td>${tx.created_at}</td>
            <td>
              <strong>${tx.tx_type}</strong>
              ${targetInfo}
              <span class="tx-sub">Ref: ${tx.ref_no}</span>
            </td>
            <td class="text-right ${cls}">${sign} ${formatRupiah(tx.amount)}</td>
            <td class="text-right"><strong>${formatRupiah(tx.balance_after)}</strong></td>
          </tr>
        `;
      })
      .join("");
  }

  function showReceipt(receipt) {
    const receiptSlot = document.getElementById("receipt-slot-indicator");
    receiptSlot.classList.add("active");

    const activeCfg = BANK_CONFIGS[state.selectedBank] || BANK_CONFIGS.BCA;
    document.getElementById("rcpt-bank-legal").textContent = receipt.bank_legal_name || activeCfg.legalName;
    document.getElementById("rcpt-location").textContent = receipt.location || `ATM MINI ${activeCfg.code} DIGITAL`;
    document.getElementById("rcpt-footer-bank").textContent = `TERIMA KASIH TELAH MENGGUNAKAN ${activeCfg.title}`;
    document.getElementById("rcpt-date").textContent = receipt.created_at;
    document.getElementById("rcpt-terminal").textContent = receipt.terminal_id || "ATM-0821";
    document.getElementById("rcpt-ref").textContent = receipt.ref_no;
    document.getElementById("rcpt-card").textContent = receipt.masked_card;
    document.getElementById("rcpt-type").textContent = receipt.tx_type.toUpperCase();
    document.getElementById("rcpt-balance").textContent = formatRupiah(receipt.balance_after);

    const targetRow = document.getElementById("rcpt-target-row");
    if (receipt.target_account) {
      document.getElementById("rcpt-target").textContent = receipt.target_account;
      targetRow.classList.remove("hidden");
    } else {
      targetRow.classList.add("hidden");
    }

    const noteRow = document.getElementById("rcpt-note-row");
    if (receipt.note) {
      document.getElementById("rcpt-note").textContent = receipt.note;
      noteRow.classList.remove("hidden");
    } else {
      noteRow.classList.add("hidden");
    }

    const amountRow = document.getElementById("rcpt-amount-row");
    if (receipt.amount > 0) {
      document.getElementById("rcpt-amount").textContent = formatRupiah(receipt.amount);
      amountRow.classList.remove("hidden");
    } else {
      amountRow.classList.add("hidden");
    }

    // Admin fee on receipt
    const adminFeeEl = document.getElementById("rcpt-admin-fee");
    const adminRow = document.getElementById("rcpt-admin-row");
    if (adminFeeEl) {
      const fee = receipt.admin_fee || 0;
      adminFeeEl.textContent = fee > 0 ? formatRupiah(fee) : "Rp 0";
      if (adminRow) adminRow.classList.remove("hidden");
    }

    // Target name on receipt
    const targetNameRow = document.getElementById("rcpt-target-name-row");
    if (targetNameRow) {
      if (receipt.target_name) {
        document.getElementById("rcpt-target-name").textContent = receipt.target_name;
        targetNameRow.classList.remove("hidden");
      } else {
        targetNameRow.classList.add("hidden");
      }
    }

    // Forex info on receipt
    const forexRow = document.getElementById("rcpt-forex-row");
    if (forexRow) {
      if (receipt.foreign_amount && receipt.foreign_currency) {
        document.getElementById("rcpt-forex").textContent =
          `${receipt.foreign_amount} ${receipt.foreign_currency} (Kurs: Rp ${(receipt.exchange_rate || 0).toLocaleString("id-ID")})`;
        forexRow.classList.remove("hidden");
      } else {
        forexRow.classList.add("hidden");
      }
    }

    showView("receipt");
  }

  // --- Card Block / Attempt UI Helpers ---
  function updateLoginLockUI(failedAttempts, isBlocked, cardDigits = "") {
    const attemptBanner = document.getElementById("login-attempt-banner");
    const attemptText = document.getElementById("login-attempt-text");
    const attemptPips = document.querySelectorAll("#login-attempt-pips span");
    const blockedBox = document.getElementById("login-blocked-box");
    const loginBtn = document.getElementById("login-submit-btn");
    const pinInput = document.getElementById("login-pin-input");

    if (isBlocked) {
      attemptBanner.classList.add("hidden");
      blockedBox.classList.remove("hidden");
      loginBtn.disabled = true;
      loginBtn.style.opacity = "0.55";
      pinInput.disabled = true;
      if ([10, 13, 15, 16].includes(cardDigits.length)) {
        localStorage.setItem("atm_last_card", cardDigits);
      }
      return;
    }

    blockedBox.classList.add("hidden");
    loginBtn.disabled = false;
    loginBtn.style.opacity = "1";
    pinInput.disabled = false;

    if (failedAttempts > 0) {
      attemptBanner.classList.remove("hidden");
      attemptText.textContent = `Percobaan ${failedAttempts} dari 3`;
      attemptPips.forEach((pip, idx) => {
        pip.classList.toggle("used", idx < failedAttempts);
      });
      if ([10, 13, 15, 16].includes(cardDigits.length)) {
        localStorage.setItem("atm_last_card", cardDigits);
      }
    } else {
      attemptBanner.classList.add("hidden");
      attemptPips.forEach((pip) => pip.classList.remove("used"));
    }
  }

  async function syncCardLockStatus(cardDigits) {
    if (![10, 13, 15, 16].includes(cardDigits.length)) {
      updateLoginLockUI(0, false);
      return;
    }
    try {
      const { ok, data } = await apiFetch(`/api/card-status?card_number=${encodeURIComponent(cardDigits)}`);
      if (ok) {
        updateLoginLockUI(data.failed_attempts || 0, Boolean(data.is_blocked), cardDigits);
        if (data.is_blocked) {
          showAlert("Kartu Terblokir", "Kartu Anda Terblokir, Silahkan Hubungi Bank");
        }
      }
    } catch (_) {
      // Ignore silent status lookup failure
    }
  }

  // --- API Fetch Helper ---
  async function apiFetch(url, options = {}) {
    const resp = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await resp.json();
    if (resp.status === 401 && state.authenticated && !url.includes("/login") && !url.includes("/change-pin") && !url.includes("/transfer")) {
      stopNotificationPolling();
      stopIdleMonitor();
      state.authenticated = false;
      syncSessionUI();
      showView("welcome");
      showAlert(
        data.code === "SESSION_TIMEOUT" ? "Sesi Otomatis Keluar" : "Sesi Berakhir",
        data.message || "Silakan login kembali."
      );
      throw new Error("UNAUTHORIZED");
    }
    return { ok: resp.ok, status: resp.status, data };
  }

  // --- 5-Minute Inactivity Auto-Logout Helpers ---
  function updateIdleCountdownUI() {
    const textEl = document.getElementById("session-timeout-text");
    const pillEl = document.getElementById("session-timeout-pill");
    if (!textEl || !pillEl) return;
    const remaining = Math.max(0, Math.ceil((state.idleDeadline - Date.now()) / 1000));
    const mins = String(Math.floor(remaining / 60)).padStart(2, "0");
    const secs = String(remaining % 60).padStart(2, "0");
    textEl.textContent = `${mins}:${secs}`;
    pillEl.classList.toggle("warning", remaining <= 30);
  }

  function stopIdleMonitor() {
    if (state.idleTimerInterval) {
      clearInterval(state.idleTimerInterval);
      state.idleTimerInterval = null;
    }
  }

  function resetIdleTimer() {
    if (!state.authenticated) return;
    state.idleDeadline = Date.now() + IDLE_TIMEOUT_SECONDS * 1000;
    updateIdleCountdownUI();
    const now = Date.now();
    if (now - state.lastServerPingAt >= 30000) {
      state.lastServerPingAt = now;
      fetch("/api/session/ping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
        .then(async (resp) => {
          if (resp.status === 401 && state.authenticated) {
            handleLogout({ autoTimeout: true });
          }
        })
        .catch(() => {});
    }
  }

  function startIdleMonitor(remainingSeconds = IDLE_TIMEOUT_SECONDS) {
    stopIdleMonitor();
    const secs = Math.max(1, Number(remainingSeconds) || IDLE_TIMEOUT_SECONDS);
    state.idleDeadline = Date.now() + secs * 1000;
    state.lastServerPingAt = Date.now();
    updateIdleCountdownUI();
    state.idleTimerInterval = setInterval(() => {
      if (!state.authenticated) {
        stopIdleMonitor();
        return;
      }
      updateIdleCountdownUI();
      if (Date.now() >= state.idleDeadline) {
        handleLogout({ autoTimeout: true });
      }
    }, 1000);
  }

  // --- Action Handlers ---
  async function handleOpenBalance() {
    try {
      const { ok, data } = await apiFetch("/api/balance");
      if (!ok) {
        playError();
        showAlert("Gagal Memuat Saldo", data.message);
        return;
      }
      state.balance = data.balance;
      syncBalanceUI();
      document.getElementById("bal-checked-at").textContent = data.checked_at;
      document.getElementById("bal-print-receipt-btn").dataset.receipt = JSON.stringify(data.receipt);
      showView("balance");
    } catch (err) {
      if (err.message !== "UNAUTHORIZED") {
        playError();
        showAlert("Kesalahan Koneksi", "Tidak dapat menghubungi server ATM.");
      }
    }
  }

  async function handleOpenMutations() {
    try {
      const { ok, data } = await apiFetch("/api/mutations");
      if (!ok) {
        playError();
        showAlert("Gagal Memuat Mutasi", data.message);
        return;
      }
      state.balance = data.balance;
      syncBalanceUI();
      renderMutationsTable(data.mutations);
      showView("mutations");
    } catch (err) {
      if (err.message !== "UNAUTHORIZED") {
        playError();
        showAlert("Kesalahan Koneksi", "Tidak dapat mengambil riwayat mutasi.");
      }
    }
  }

  async function processWithdraw(amount) {
    try {
      const { ok, data } = await apiFetch("/api/withdraw", {
        method: "POST",
        body: JSON.stringify({ amount }),
      });
      if (!ok) {
        playError();
        const title = data.code === "INSUFFICIENT_BALANCE" ? "Saldo Tidak Cukup" : "Penarikan Gagal";
        const msg =
          data.code === "INSUFFICIENT_BALANCE"
            ? `Saldo Tidak Cukup! Saldo Anda saat ini ${formatRupiah(data.balance)}, sedangkan penarikan sebesar ${formatRupiah(amount)}.`
            : data.message;
        showAlert(title, msg);
        return;
      }
      state.balance = data.balance;
      syncBalanceUI();
      renderMutationsTable(data.mutations);
      document.getElementById("withdraw-custom-input").value = "";
      playSuccess();
      showReceipt(data.receipt);
    } catch (err) {
      if (err.message !== "UNAUTHORIZED") {
        playError();
        showAlert("Kesalahan Jaringan", "Gagal memproses penarikan tunai.");
      }
    }
  }

  async function handleLogout(options = {}) {
    if (state.isLoggingOut) return;
    state.isLoggingOut = true;
    const isAutoTimeout = Boolean(options && options.autoTimeout);
    stopNotificationPolling();
    stopIdleMonitor();
    try {
      await fetch("/api/logout", { method: "POST" });
    } catch (_) {
      // Ignore network hiccup on logout cleanup
    }
    state.authenticated = false;
    state.balance = 0;
    state.rawCardNumber = "";
    state.formattedCardNumber = "";
    state.mutations = [];
    state.notifications = [];
    state.seenNotifIds.clear();
    renderIncomingNotifications([]);
    document.getElementById("receipt-slot-indicator").classList.remove("active");
    document.getElementById("login-card-input").value = "";
    document.getElementById("login-pin-input").value = "";
    updateCardPreview("");
    updatePinDots("");
    syncSessionUI();

    const goodbyeTitle = document.getElementById("goodbye-title");
    const goodbyeMsg = document.getElementById("goodbye-message");
    if (isAutoTimeout) {
      if (goodbyeTitle) goodbyeTitle.textContent = "SESI BERAKHIR OTOMATIS";
      if (goodbyeMsg) {
        goodbyeMsg.textContent =
          "ATM tidak digunakan selama 5 menit. Demi keamanan, sesi Anda telah keluar otomatis dan kartu dikeluarkan.";
      }
      playError();
      showView("goodbye");
      showAlert(
        "Sesi Otomatis Keluar",
        "ATM tidak digunakan selama 5 menit. Silakan masukkan kartu kembali jika ingin bertransaksi."
      );
    } else {
      if (goodbyeTitle) goodbyeTitle.textContent = "TERIMA KASIH";
      if (goodbyeMsg) {
        goodbyeMsg.textContent =
          "Transaksi Anda telah selesai. Silakan ambil kartu ATM Anda dari slot mesin.";
      }
      playSuccess();
      showView("goodbye");
    }
    state.isLoggingOut = false;
  }

  // --- Event Bindings ---
  function bindEvents() {
    // Reset 5-minute idle timer on real user activity
    ["pointerdown", "keydown", "touchstart", "input", "click"].forEach((evt) => {
      document.addEventListener(
        evt,
        () => {
          if (state.authenticated) resetIdleTimer();
        },
        { passive: true }
      );
    });

    // Global click sound on all buttons
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (btn && btn.id !== "sound-toggle-btn") {
        playClick();
      }
    });

    // Bank selection buttons (5 banks)
    document.querySelectorAll("[data-bank-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectBank(btn.dataset.bankChoice);
      });
    });

    // Top-right GANTI BANK button (works anytime without page refresh)
    document.getElementById("switch-bank-btn").addEventListener("click", () => {
      showView("bank-select");
    });

    // Sound toggle
    document.getElementById("sound-toggle-btn").addEventListener("click", () => {
      state.soundEnabled = !state.soundEnabled;
      document.getElementById("sound-icon").textContent = state.soundEnabled ? "🔊" : "🔇";
      document.getElementById("sound-label").textContent = state.soundEnabled ? "Suara ON" : "Senyap";
      if (state.soundEnabled) playClick();
    });

    // Alert close
    document.getElementById("global-alert-close").addEventListener("click", hideAlert);

    // Balance visibility toggle
    document.getElementById("toggle-balance-btn").addEventListener("click", () => {
      state.hideBalance = !state.hideBalance;
      syncBalanceUI();
    });

    // Copy active card number
    document.getElementById("copy-card-btn").addEventListener("click", async () => {
      if (!state.rawCardNumber) return;
      const copied = await copyTextToClipboard(state.rawCardNumber);
      if (copied) {
        playSuccess();
        showAlert("Nomor Kartu Disalin", `Nomor kartu ${state.formattedCardNumber} siap dibagikan untuk transfer.`, true);
      } else {
        showAlert("Info Nomor Kartu", `Nomor kartu Anda: ${state.rawCardNumber}`, true);
      }
    });

    // Mark incoming transfer notifications as read
    document.getElementById("mark-notifs-read-btn").addEventListener("click", async () => {
      try {
        await apiFetch("/api/notifications/read", { method: "POST", body: JSON.stringify({}) });
        renderIncomingNotifications([]);
      } catch (_) {}
    });

    // Welcome card & PIN inputs
    const cardInput = document.getElementById("login-card-input");
    const pinInput = document.getElementById("login-pin-input");

    cardInput.addEventListener("focus", () => {
      state.activeWelcomeField = "card";
    });
    pinInput.addEventListener("focus", () => {
      state.activeWelcomeField = "pin";
    });

    cardInput.addEventListener("input", () => {
      const digits = cardInput.value.replace(/\D/g, "").slice(0, 16);
      cardInput.value = formatCardInput(digits);
      updateCardPreview(digits);
      const expected = getActiveCardDigitCount();
      if ([10, 13, 15, 16].includes(digits.length)) {
        syncCardLockStatus(digits).then(() => {
          if (digits.length === expected && !pinInput.disabled) pinInput.focus();
        });
      } else {
        updateLoginLockUI(0, false);
      }
    });

    pinInput.addEventListener("input", () => {
      const digits = pinInput.value.replace(/\D/g, "").slice(0, 6);
      pinInput.value = digits;
      updatePinDots(digits);
    });

    // Demo card quick-fill (uses realistic per-bank demo card length)
    document.getElementById("fill-demo-btn").addEventListener("click", () => {
      const cfg = BANK_CONFIGS[state.selectedBank] || BANK_CONFIGS.BCA;
      const demo = cfg.demoCard;
      cardInput.value = formatCardInput(demo);
      updateCardPreview(demo);
      syncCardLockStatus(demo).then(() => {
        if (!pinInput.disabled) pinInput.focus();
      });
    });

    // On-screen keypad
    document.getElementById("welcome-keypad").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const key = btn.dataset.key;
      const action = btn.dataset.action;

      if (state.activeWelcomeField === "card") {
        const expected = getActiveCardDigitCount();
        let digits = cardInput.value.replace(/\D/g, "");
        if (key !== undefined && digits.length < 16) {
          digits += key;
        } else if (action === "backspace") {
          digits = digits.slice(0, -1);
        } else if (action === "clear") {
          digits = "";
        }
        cardInput.value = formatCardInput(digits);
        updateCardPreview(digits);
        if (digits.length === expected && key !== undefined) {
          state.activeWelcomeField = "pin";
          syncCardLockStatus(digits).then(() => {
            if (!pinInput.disabled) pinInput.focus();
          });
        } else if ([10, 13, 15, 16].includes(digits.length)) {
          syncCardLockStatus(digits);
        } else {
          updateLoginLockUI(0, false);
        }
      } else {
        if (pinInput.disabled) return;
        let digits = pinInput.value.replace(/\D/g, "");
        if (key !== undefined && digits.length < 6) {
          digits += key;
        } else if (action === "backspace") {
          digits = digits.slice(0, -1);
        } else if (action === "clear") {
          digits = "";
        }
        pinInput.value = digits;
        updatePinDots(digits);
      }
    });

    // ======== REGISTER / CREATE NEW CARD ========
    function openRegisterView() {
      const bankSel = document.getElementById("reg-bank-select");
      bankSel.value = state.selectedBank || "BCA";
      document.getElementById("register-form").reset();
      bankSel.value = state.selectedBank || "BCA";
      document.getElementById("register-form-grid").classList.remove("hidden");
      document.getElementById("reg-success-panel").classList.add("hidden");
      updateRegisterCardPreview();
      showView("register");
    }

    document.getElementById("open-register-btn").addEventListener("click", openRegisterView);
    document.getElementById("bank-select-register-btn").addEventListener("click", openRegisterView);
    document.getElementById("reg-back-to-login-btn").addEventListener("click", () => {
      if (!state.selectedBank) applyBankTheme("BCA");
      showView("welcome");
    });

    document.getElementById("reg-bank-select").addEventListener("change", updateRegisterCardPreview);
    document.getElementById("reg-name-input").addEventListener("input", updateRegisterCardPreview);
    document.getElementById("reg-card-input").addEventListener("input", updateRegisterCardPreview);
    document.getElementById("reg-random-card-btn").addEventListener("click", () => {
      const bankCode = document.getElementById("reg-bank-select").value || "BCA";
      const cfg = BANK_CONFIGS[bankCode] || BANK_CONFIGS.BCA;
      const prefixes = { BRI: "0021", BCA: "5289", MANDIRI: "1320", BNI: "0194", BSI: "7110" };
      const prefix = prefixes[bankCode] || "5289";
      let digits = prefix;
      while (digits.length < cfg.cardDigits) {
        digits += Math.floor(Math.random() * 10);
      }
      digits = digits.slice(0, cfg.cardDigits);
      document.getElementById("reg-card-input").value = formatCardInput(digits);
      updateRegisterCardPreview();
    });

    document.getElementById("register-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      hideAlert();
      const bankCode = document.getElementById("reg-bank-select").value;
      const cfg = BANK_CONFIGS[bankCode] || BANK_CONFIGS.BCA;
      const holderName = document.getElementById("reg-name-input").value.trim();
      const customCard = document.getElementById("reg-card-input").value.replace(/\D/g, "");
      const pin = document.getElementById("reg-pin-input").value.replace(/\D/g, "");
      const confirmPin = document.getElementById("reg-confirm-pin-input").value.replace(/\D/g, "");

      if (customCard.length > 0 && customCard.length !== cfg.cardDigits) {
        playError();
        showAlert(
          "Nomor Kartu Tidak Valid",
          `Nomor kartu ${cfg.name} harus ${cfg.cardDigits} digit angka (atau kosongkan untuk dibuat otomatis).`
        );
        return;
      }
      if (pin.length !== 6) {
        playError();
        showAlert("PIN Tidak Valid", "PIN harus terdiri dari 6 digit angka.");
        return;
      }
      if (pin !== confirmPin) {
        playError();
        showAlert("PIN Tidak Cocok", "Konfirmasi PIN harus sama dengan PIN baru.");
        return;
      }

      const submitBtn = document.getElementById("reg-submit-btn");
      submitBtn.disabled = true;
      submitBtn.textContent = "MEMBUAT KARTU...";

      try {
        const { ok, data } = await apiFetch("/api/register", {
          method: "POST",
          body: JSON.stringify({
            bank: bankCode,
            holder_name: holderName,
            card_number: customCard,
            pin,
            confirm_pin: confirmPin,
          }),
        });
        submitBtn.disabled = false;
        submitBtn.textContent = "✨ BUAT KARTU BARU ➔";

        if (!ok) {
          playError();
          showAlert("Pendaftaran Gagal", data.message);
          return;
        }

        const acct = data.account;
        const cfg = BANK_CONFIGS[acct.bank_code] || BANK_CONFIGS.BCA;
        state.lastCreatedAccount = {
          cardNumber: acct.raw_card_number,
          pin,
          bank: acct.bank_code,
        };

        const doneVisual = document.getElementById("reg-done-card-visual");
        doneVisual.setAttribute("data-card-bank", acct.bank_code);
        document.getElementById("reg-done-bank-tag").textContent = cfg.cardTag;
        document.getElementById("reg-done-digit-badge").textContent = `${acct.digit_length} DIGIT`;
        document.getElementById("reg-done-card-number").textContent = acct.card_number;
        document.getElementById("reg-done-balance").textContent = formatRupiah(acct.balance);
        document.getElementById("reg-done-holder").textContent = acct.holder_name;
        document.getElementById("reg-done-network-badge").textContent = cfg.network;

        document.getElementById("reg-info-name").textContent = acct.holder_name;
        document.getElementById("reg-info-bank").textContent = `${acct.bank_name} (${acct.digit_length} Digit)`;
        document.getElementById("reg-info-number").textContent = acct.card_number;
        document.getElementById("reg-info-balance").textContent = formatRupiah(acct.balance);

        document.getElementById("register-form-grid").classList.add("hidden");
        document.getElementById("reg-success-panel").classList.remove("hidden");
        playSuccess();
      } catch (_) {
        submitBtn.disabled = false;
        submitBtn.textContent = "✨ BUAT KARTU BARU ➔";
        playError();
        showAlert("Kesalahan Jaringan", "Gagal membuat kartu baru.");
      }
    });

    document.getElementById("reg-copy-card-btn").addEventListener("click", async () => {
      if (!state.lastCreatedAccount) return;
      const ok = await copyTextToClipboard(state.lastCreatedAccount.cardNumber);
      if (ok) {
        playSuccess();
        showAlert("Disalin", `Nomor kartu ${state.lastCreatedAccount.cardNumber} berhasil disalin.`, true);
      } else {
        showAlert("Nomor Kartu", state.lastCreatedAccount.cardNumber, true);
      }
    });

    document.getElementById("reg-go-login-btn").addEventListener("click", async () => {
      if (!state.lastCreatedAccount) return;
      const { cardNumber, pin, bank } = state.lastCreatedAccount;
      applyBankTheme(bank);
      try {
        const { ok, data } = await apiFetch("/api/login", {
          method: "POST",
          body: JSON.stringify({ card_number: cardNumber, pin, bank }),
        });
        if (ok) {
          applyAuthenticatedSession(data);
          playSuccess();
          showView("menu");
          return;
        }
      } catch (_) {}
      cardInput.value = formatCardInput(cardNumber);
      updateCardPreview(cardNumber);
      showView("welcome");
    });

    function applyAuthenticatedSession(data) {
      state.authenticated = true;
      if (data.bank) applyBankTheme(data.bank);
      state.balance = data.account.balance;
      state.rawCardNumber = data.account.raw_card_number || "";
      state.formattedCardNumber = data.account.card_number || "";
      state.maskedCard = data.account.masked_card;
      state.holderName = data.account.holder_name;
      state.accountBankCode = data.account.bank_code || data.bank || "BCA";
      const notifs = data.notifications || [];
      state.seenNotifIds = new Set(notifs.map((n) => n.id));
      renderMutationsTable(data.mutations);
      renderIncomingNotifications(notifs);
      syncSessionUI();
      startNotificationPolling();
      startIdleMonitor(data.idle_remaining_seconds || IDLE_TIMEOUT_SECONDS);
    }

    // Login submit
    document.getElementById("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      hideAlert();
      const cardNumber = cardInput.value.replace(/\D/g, "");
      const pin = pinInput.value.replace(/\D/g, "");

      try {
        const { ok, data } = await apiFetch("/api/login", {
          method: "POST",
          body: JSON.stringify({
            card_number: cardNumber,
            pin,
            bank: state.selectedBank || "BCA",
          }),
        });
        if (!ok) {
          playError();
          pinInput.value = "";
          updatePinDots("");
          updateLoginLockUI(data.failed_attempts || 0, Boolean(data.blocked), cardNumber);
          const alertTitle = data.blocked ? "Kartu Terblokir" : "Login Ditolak";
          showAlert(alertTitle, data.message);
          return;
        }
        localStorage.removeItem("atm_last_card");
        updateLoginLockUI(0, false);
        applyAuthenticatedSession(data);
        playSuccess();
        showView("menu");
      } catch (_) {
        playError();
        showAlert("Kesalahan Jaringan", "Gagal terhubung ke server ATM.");
      }
    });

    // Navigation buttons
    document.addEventListener("click", (e) => {
      const navBtn = e.target.closest("[data-nav]");
      if (!navBtn) return;
      const dest = navBtn.dataset.nav;
      if (dest === "balance") {
        handleOpenBalance();
      } else if (dest === "mutations") {
        handleOpenMutations();
      } else {
        if (dest === "menu") {
          document.getElementById("receipt-slot-indicator").classList.remove("active");
        }
        showView(dest);
      }
    });

    // Balance receipt print view button
    document.getElementById("bal-print-receipt-btn").addEventListener("click", (e) => {
      const raw = e.currentTarget.dataset.receipt;
      if (raw) {
        showReceipt(JSON.parse(raw));
      }
    });

    // Tarik Tunai preset buttons
    document.querySelectorAll("[data-withdraw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const amount = Number(btn.dataset.withdraw);
        processWithdraw(amount);
      });
    });

    // Tarik Tunai custom form
    document.getElementById("withdraw-custom-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById("withdraw-custom-input").value);
      processWithdraw(amount);
    });

    // Deposit quick chips
    document.querySelectorAll("[data-add-deposit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById("deposit-amount-input");
        const curr = Number(input.value) || 0;
        input.value = curr + Number(btn.dataset.addDeposit);
      });
    });

    document.getElementById("deposit-reset-btn").addEventListener("click", () => {
      document.getElementById("deposit-amount-input").value = "";
    });

    // Deposit submit
    document.getElementById("deposit-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const amount = Number(document.getElementById("deposit-amount-input").value);
      try {
        const { ok, data } = await apiFetch("/api/deposit", {
          method: "POST",
          body: JSON.stringify({ amount }),
        });
        if (!ok) {
          playError();
          showAlert("Setor Tunai Gagal", data.message);
          return;
        }
        state.balance = data.balance;
        syncBalanceUI();
        renderMutationsTable(data.mutations);
        document.getElementById("deposit-amount-input").value = "";
        playSuccess();
        showReceipt(data.receipt);
      } catch (err) {
        if (err.message !== "UNAUTHORIZED") {
          playError();
          showAlert("Kesalahan Jaringan", "Gagal memproses setor tunai.");
        }
      }
    });

    // ======== ADVANCED TRANSFER SYSTEM ========
    const ADMIN_FEES = { sesama: 0, bank_lain: 6500, ewallet: 1000, luar_negeri: 50000 };
    const EXCHANGE_RATES_LOCAL = {
      USD: 15800, SGD: 11800, EUR: 17200, GBP: 20100, JPY: 105,
      AUD: 10500, MYR: 3400, THB: 445, CNY: 2180, KRW: 12,
    };
    const DEST_BANKS_LOCAL = ["BCA", "BRI", "Mandiri", "BNI", "BSI", "CIMB Niaga", "Danamon", "Permata", "BTN", "Mega"];
    const DEST_EWALLETS_LOCAL = ["DANA", "GoPay", "OVO", "ShopeePay", "LinkAja"];
    const DEST_COUNTRIES_LOCAL = {
      "Amerika Serikat": "USD", "Singapura": "SGD", "Uni Eropa": "EUR",
      "Inggris": "GBP", "Jepang": "JPY", "Australia": "AUD",
      "Malaysia": "MYR", "Thailand": "THB", "Tiongkok": "CNY", "Korea Selatan": "KRW",
    };
    const TYPE_LABELS = {
      sesama: "Sesama Bank", bank_lain: "Bank Lain", ewallet: "E-Wallet", luar_negeri: "Luar Negeri / Internasional",
    };

    const tfState = {
      type: "", targetAccount: "", targetName: "", amount: 0,
      adminFee: 0, total: 0, destBank: "", destEwallet: "",
      destCountry: "", destCurrency: "", swiftCode: "", exchangeRate: 0, foreignAmount: 0,
    };

    function showTransferStep(step) {
      document.querySelectorAll(".tf-step-content").forEach(el => el.classList.remove("active"));
      const target = document.getElementById(`tf-step-${step}`);
      if (target) target.classList.add("active");

      document.querySelectorAll(".tf-step-indicator .tf-step").forEach(el => {
        const s = Number(el.dataset.step);
        el.classList.toggle("active", s === step);
        el.classList.toggle("done", s < step);
      });
    }

    function populateTransferDropdowns() {
      const bankSel = document.getElementById("tf-bank-select");
      if (bankSel.options.length <= 1) {
        DEST_BANKS_LOCAL.forEach(b => {
          const opt = document.createElement("option");
          opt.value = b; opt.textContent = b;
          bankSel.appendChild(opt);
        });
      }
      const ewSel = document.getElementById("tf-ewallet-select");
      if (ewSel.options.length <= 1) {
        DEST_EWALLETS_LOCAL.forEach(e => {
          const opt = document.createElement("option");
          opt.value = e; opt.textContent = e;
          ewSel.appendChild(opt);
        });
      }
      const countrySel = document.getElementById("tf-country-select");
      if (countrySel.options.length <= 1) {
        Object.entries(DEST_COUNTRIES_LOCAL).forEach(([country, cur]) => {
          const opt = document.createElement("option");
          opt.value = country; opt.textContent = `${country} (${cur})`;
          countrySel.appendChild(opt);
        });
      }
    }

    function configureTransferForm(type) {
      tfState.type = type;
      const titleEl = document.getElementById("tf-form-title");
      const targetLabel = document.getElementById("tf-target-label");
      const targetInput = document.getElementById("transfer-target-input");
      const convertHint = document.getElementById("tf-converted-hint");

      // Hide all optional groups
      ["tf-bank-group", "tf-ewallet-group", "tf-country-group", "tf-currency-group", "tf-swift-group"].forEach(id => {
        document.getElementById(id).classList.add("hidden");
      });
      convertHint.textContent = "";

      if (type === "sesama") {
        titleEl.textContent = "Transfer Sesama Bank / Antar Kartu";
        targetLabel.textContent = "Nomor Kartu / Rekening Tujuan (Teman)";
        targetInput.maxLength = 16;
        targetInput.placeholder = "Contoh: 8820192837";
      } else if (type === "bank_lain") {
        titleEl.textContent = "Transfer ke Bank Lain";
        targetLabel.textContent = "Nomor Kartu / Rekening Tujuan";
        targetInput.maxLength = 16;
        targetInput.placeholder = "Contoh: 002101001234501";
        document.getElementById("tf-bank-group").classList.remove("hidden");
      } else if (type === "ewallet") {
        titleEl.textContent = "Transfer ke E-Wallet";
        targetLabel.textContent = "Nomor HP Tujuan (10–14 Digit)";
        targetInput.maxLength = 14;
        targetInput.placeholder = "Contoh: 081234567890";
        document.getElementById("tf-ewallet-group").classList.remove("hidden");
      } else if (type === "luar_negeri") {
        titleEl.textContent = "Transfer Internasional";
        targetLabel.textContent = "Nomor Rekening Internasional";
        targetInput.maxLength = 20;
        targetInput.placeholder = "Contoh: 123456789012";
        ["tf-country-group", "tf-currency-group", "tf-swift-group"].forEach(id => {
          document.getElementById(id).classList.remove("hidden");
        });
      }

      populateTransferDropdowns();
      targetInput.value = "";
      document.getElementById("transfer-amount-input").value = "";
      document.getElementById("tf-bank-select").value = "";
      document.getElementById("tf-ewallet-select").value = "";
      document.getElementById("tf-country-select").value = "";
      document.getElementById("tf-swift-input").value = "";
      document.getElementById("tf-currency-label").textContent = "-";
      document.getElementById("tf-rate-label").textContent = "Kurs: -";
    }

    // Country dropdown changes update currency info
    document.getElementById("tf-country-select").addEventListener("change", () => {
      const country = document.getElementById("tf-country-select").value;
      const currency = DEST_COUNTRIES_LOCAL[country] || "";
      const rate = EXCHANGE_RATES_LOCAL[currency] || 0;
      document.getElementById("tf-currency-label").textContent = currency || "-";
      document.getElementById("tf-rate-label").textContent = rate ? `Kurs: 1 ${currency} = Rp ${rate.toLocaleString("id-ID")}` : "Kurs: -";
      tfState.destCurrency = currency;
      tfState.exchangeRate = rate;
      updateForexHint();
    });

    // Amount input updates forex hint for international
    document.getElementById("transfer-amount-input").addEventListener("input", updateForexHint);

    function updateForexHint() {
      const hint = document.getElementById("tf-converted-hint");
      if (tfState.type !== "luar_negeri" || !tfState.exchangeRate) {
        hint.textContent = "";
        return;
      }
      const amt = Number(document.getElementById("transfer-amount-input").value) || 0;
      if (amt > 0) {
        const foreign = (amt / tfState.exchangeRate).toFixed(2);
        hint.textContent = `≈ ${foreign} ${tfState.destCurrency}`;
      } else {
        hint.textContent = "";
      }
    }

    // Transfer type buttons
    document.querySelectorAll("[data-tf-type]").forEach(btn => {
      btn.addEventListener("click", () => {
        configureTransferForm(btn.dataset.tfType);
        showTransferStep(2);
      });
    });

    // Back buttons
    document.getElementById("tf-back-to-step1").addEventListener("click", () => showTransferStep(1));
    document.getElementById("tf-back-to-step2").addEventListener("click", () => showTransferStep(2));

    // Sample target fill (context-aware)
    document.getElementById("fill-sample-target-btn").addEventListener("click", () => {
      const inp = document.getElementById("transfer-target-input");
      if (tfState.type === "ewallet") inp.value = "081234567890";
      else if (tfState.type === "luar_negeri") inp.value = "123456789012";
      else inp.value = "8820192837";
    });

    // Transfer form submit → go to confirmation
    document.getElementById("transfer-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      hideAlert();
      const type = tfState.type;
      const targetAccount = document.getElementById("transfer-target-input").value.replace(/\D/g, "");
      const amount = Number(document.getElementById("transfer-amount-input").value);

      // Client-side validations
      if (amount < 10000) {
        playError();
        showAlert("Nominal Terlalu Kecil", "Minimal transfer adalah Rp 10.000.");
        return;
      }
      if (type === "bank_lain" && !document.getElementById("tf-bank-select").value) {
        playError();
        showAlert("Bank Belum Dipilih", "Silakan pilih bank tujuan terlebih dahulu.");
        return;
      }
      if (type === "ewallet" && !document.getElementById("tf-ewallet-select").value) {
        playError();
        showAlert("E-Wallet Belum Dipilih", "Silakan pilih e-wallet tujuan terlebih dahulu.");
        return;
      }
      if (type === "luar_negeri") {
        if (!document.getElementById("tf-country-select").value) {
          playError(); showAlert("Negara Belum Dipilih", "Silakan pilih negara tujuan."); return;
        }
        const swift = document.getElementById("tf-swift-input").value.trim();
        if (!swift || swift.length < 8) {
          playError(); showAlert("Kode SWIFT Tidak Valid", "Kode SWIFT harus minimal 8 karakter."); return;
        }
      }

      // Lookup target name (real database lookup for card transfers)
      let targetName = "PENERIMA";
      try {
        const { ok, data } = await apiFetch("/api/transfer-lookup", {
          method: "POST",
          body: JSON.stringify({ target_account: targetAccount, transfer_type: type }),
        });
        if (!ok) {
          playError();
          showAlert(data.code === "CARD_NOT_FOUND" ? "Kartu Tidak Ditemukan" : "Tujuan Tidak Valid", data.message || "Kartu tidak ditemukan");
          return;
        }
        targetName = data.target_name;
      } catch (err) {
        if (err.message !== "UNAUTHORIZED") {
          playError();
          showAlert("Kesalahan Koneksi", "Gagal memverifikasi nomor kartu tujuan.");
        }
        return;
      }

      // Build confirmation state
      const adminFee = ADMIN_FEES[type] || 0;
      const total = amount + adminFee;
      const destBank = document.getElementById("tf-bank-select").value;
      const destEwallet = document.getElementById("tf-ewallet-select").value;
      const destCountry = document.getElementById("tf-country-select").value;
      const destCurrency = tfState.destCurrency;
      const swiftCode = document.getElementById("tf-swift-input").value.trim().toUpperCase();
      const exchangeRate = tfState.exchangeRate;
      const foreignAmount = exchangeRate > 0 ? (amount / exchangeRate).toFixed(2) : 0;

      Object.assign(tfState, {
        targetAccount, targetName, amount, adminFee, total,
        destBank, destEwallet, destCountry, destCurrency, swiftCode, exchangeRate, foreignAmount,
      });

      // Populate confirmation
      document.getElementById("tfc-type").textContent = TYPE_LABELS[type] || type;
      document.getElementById("tfc-name").textContent = targetName;
      document.getElementById("tfc-target").textContent = targetAccount;
      document.getElementById("tfc-amount").textContent = formatRupiah(amount);
      document.getElementById("tfc-admin").textContent = adminFee === 0 ? "Gratis" : formatRupiah(adminFee);
      document.getElementById("tfc-total").textContent = formatRupiah(total);

      // Conditional rows
      const bankRow = document.getElementById("tfc-bank-row");
      const ewRow = document.getElementById("tfc-ewallet-row");
      const countryRow = document.getElementById("tfc-country-row");
      const forexRow = document.getElementById("tfc-forex-row");
      bankRow.classList.add("hidden"); ewRow.classList.add("hidden");
      countryRow.classList.add("hidden"); forexRow.classList.add("hidden");

      if (type === "bank_lain") {
        document.getElementById("tfc-bank").textContent = destBank;
        bankRow.classList.remove("hidden");
      } else if (type === "ewallet") {
        document.getElementById("tfc-ewallet").textContent = destEwallet;
        ewRow.classList.remove("hidden");
      } else if (type === "luar_negeri") {
        document.getElementById("tfc-country").textContent = `${destCountry} / SWIFT: ${swiftCode}`;
        countryRow.classList.remove("hidden");
        if (exchangeRate > 0) {
          document.getElementById("tfc-forex").textContent = `${foreignAmount} ${destCurrency} (Kurs: Rp ${exchangeRate.toLocaleString("id-ID")}/${destCurrency})`;
          forexRow.classList.remove("hidden");
        }
      }

      const tfPinInput = document.getElementById("tf-pin-input");
      if (tfPinInput) tfPinInput.value = "";
      showTransferStep(3);
    });

    // Confirm transfer → execute
    document.getElementById("tf-confirm-btn").addEventListener("click", async () => {
      hideAlert();
      const tfPinInput = document.getElementById("tf-pin-input");
      const pin = tfPinInput ? tfPinInput.value.replace(/\D/g, "") : "";
      if (pin.length !== 6) {
        playError();
        showAlert("PIN Diperlukan", "Masukkan PIN 6 digit untuk konfirmasi transfer.");
        if (tfPinInput) tfPinInput.focus();
        return;
      }

      const btn = document.getElementById("tf-confirm-btn");
      btn.disabled = true;
      btn.textContent = "MEMPROSES...";

      try {
        const { ok, data } = await apiFetch("/api/transfer", {
          method: "POST",
          body: JSON.stringify({
            transfer_type: tfState.type,
            target_account: tfState.targetAccount,
            amount: tfState.amount,
            pin,
            dest_bank: tfState.destBank,
            dest_ewallet: tfState.destEwallet,
            dest_country: tfState.destCountry,
            dest_currency: tfState.destCurrency,
            swift_code: tfState.swiftCode,
          }),
        });

        btn.disabled = false;
        btn.textContent = "✓ KONFIRMASI TRANSFER ➔";

        if (!ok) {
          playError();
          if (data.code === "INVALID_PIN" && tfPinInput) {
            tfPinInput.value = "";
            tfPinInput.focus();
          }
          let title = "Transfer Gagal";
          if (data.code === "INSUFFICIENT_BALANCE") title = "Saldo Tidak Cukup";
          else if (data.code === "CARD_NOT_FOUND") title = "Kartu Tidak Ditemukan";
          else if (data.code === "INVALID_PIN") title = "PIN Salah";
          const msg = data.code === "INSUFFICIENT_BALANCE"
            ? `Saldo tidak cukup! Saldo Anda ${formatRupiah(data.balance)}, sedangkan total transfer ${formatRupiah(tfState.total)}.`
            : data.message;
          showAlert(title, msg);
          return;
        }

        state.balance = data.balance;
        syncBalanceUI();
        renderMutationsTable(data.mutations);

        // Reset transfer form
        showTransferStep(1);
        document.getElementById("transfer-target-input").value = "";
        document.getElementById("transfer-amount-input").value = "";
        if (tfPinInput) tfPinInput.value = "";

        playSuccess();
        showReceipt(data.receipt);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "✓ KONFIRMASI TRANSFER ➔";
        if (err.message !== "UNAUTHORIZED") {
          playError();
          showAlert("Kesalahan Jaringan", "Gagal memproses transfer.");
        }
      }
    });

    // When navigating to transfer view, always reset to step 1
    const origShowView = showView;
    showView = function(viewName) {
      origShowView(viewName);
      if (viewName === "transfer") {
        showTransferStep(1);
      }
    };

    // Change PIN submit
    document.getElementById("change-pin-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const oldPin = document.getElementById("old-pin-input").value.replace(/\D/g, "");
      const newPin = document.getElementById("new-pin-input").value.replace(/\D/g, "");
      const confirmPin = document.getElementById("confirm-pin-input").value.replace(/\D/g, "");

      try {
        const { ok, data } = await apiFetch("/api/change-pin", {
          method: "POST",
          body: JSON.stringify({ old_pin: oldPin, new_pin: newPin, confirm_pin: confirmPin }),
        });
        if (!ok) {
          playError();
          showAlert("Ganti PIN Gagal", data.message);
          return;
        }
        document.getElementById("change-pin-form").reset();
        playSuccess();
        showReceipt(data.receipt);
      } catch (err) {
        if (err.message !== "UNAUTHORIZED") {
          playError();
          showAlert("Kesalahan Jaringan", "Gagal memperbarui PIN.");
        }
      }
    });

    // Admin Unblock Modal handlers
    const unblockModal = document.getElementById("unblock-modal");
    const adminPinInput = document.getElementById("admin-pin-input");
    const unblockError = document.getElementById("unblock-modal-error");

    function closeUnblockModal() {
      unblockModal.classList.add("hidden");
      adminPinInput.value = "";
      unblockError.classList.add("hidden");
      unblockError.textContent = "";
    }

    document.getElementById("open-unblock-modal-btn").addEventListener("click", () => {
      const cardDigits = cardInput.value.replace(/\D/g, "");
      document.getElementById("unblock-card-label").textContent = formatCardInput(cardDigits);
      unblockError.classList.add("hidden");
      adminPinInput.value = "";
      unblockModal.classList.remove("hidden");
      adminPinInput.focus();
    });

    document.getElementById("close-unblock-modal-btn").addEventListener("click", closeUnblockModal);
    document.getElementById("cancel-unblock-btn").addEventListener("click", closeUnblockModal);

    document.getElementById("unblock-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const cardDigits = cardInput.value.replace(/\D/g, "");
      const adminPin = adminPinInput.value.replace(/\D/g, "");
      unblockError.classList.add("hidden");

      try {
        const { ok, data } = await apiFetch("/api/unblock", {
          method: "POST",
          body: JSON.stringify({ card_number: cardDigits, admin_pin: adminPin }),
        });
        if (!ok) {
          playError();
          unblockError.textContent = data.message || "PIN Admin salah! Kartu tetap terblokir.";
          unblockError.classList.remove("hidden");
          adminPinInput.value = "";
          adminPinInput.focus();
          return;
        }
        closeUnblockModal();
        localStorage.removeItem("atm_last_card");
        updateLoginLockUI(0, false);
        pinInput.value = "";
        updatePinDots("");
        pinInput.focus();
        playSuccess();
        showAlert("Kartu Terbuka", data.message, true);
      } catch (_) {
        playError();
        unblockError.textContent = "Gagal menghubungi server untuk membuka blokir.";
        unblockError.classList.remove("hidden");
      }
    });

    // Print Receipt
    document.getElementById("print-receipt-btn").addEventListener("click", () => {
      playPrint();
      setTimeout(() => window.print(), 180);
    });

    // Logout buttons
    document.getElementById("menu-logout-btn").addEventListener("click", () => handleLogout());
    document.getElementById("receipt-logout-btn").addEventListener("click", () => handleLogout());
    document.getElementById("back-to-welcome-btn").addEventListener("click", () => {
      showView("bank-select");
    });

    // Expose session helper on window-independent closure? Keep restoreSession clean below.
    bindEvents.applyAuthenticatedSession = applyAuthenticatedSession;
  }

  // --- Restore Session on Initial Load ---
  async function restoreSession() {
    let expiredMessage = "";
    try {
      const { ok, data } = await apiFetch("/api/session");
      if (ok && data.authenticated) {
        if (bindEvents.applyAuthenticatedSession) {
          bindEvents.applyAuthenticatedSession(data);
        }
        showView("menu");
        return;
      }
      if (ok && data.expired && data.message) {
        expiredMessage = data.message;
      }
    } catch (_) {
      // Fallback to bank selection screen
    }

    // Always start at PILIH BANK screen before login
    applyBankTheme(null);
    showView("bank-select");
    if (expiredMessage) {
      showAlert("Sesi Otomatis Keluar", expiredMessage);
    }

    const savedCard = (localStorage.getItem("atm_last_card") || "").replace(/\D/g, "");
    if ([10, 13, 15, 16].includes(savedCard.length)) {
      const cardEl = document.getElementById("login-card-input");
      cardEl.value = formatCardInput(savedCard);
      updateCardPreview(savedCard);
    }
  }

  updateClock();
  setInterval(updateClock, 1000);
  bindEvents();
  restoreSession();
})();
