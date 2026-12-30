const app = {
  currentDate: new Date(),
  selectedShift: 'ALL',
  pendingModalShift: 'ALL',
  cachedDuty: null,
  cachedMatrix: null,
  config: null,
  editorOfficers: [],
  masterOfficers: [],
  editorDrafts: {},
  editorTargetMode: 'current',
  nextMonthTabOpen: false,
  editorMonth: 'October',
  editorYear: 2026,
  matrixMonth: 'October',
  matrixYear: 2026,
  currentUser: null,
  currentTemplateKey: 'MOD1',
  pendingConfirmCallback: null,

  initCurrentPeriod() {
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      month: 'numeric',
      year: 'numeric'
    });
    const parts = formatter.formatToParts(now);
    const mIdx = parseInt(parts.find(p => p.type === 'month')?.value || (now.getMonth() + 1), 10) - 1;
    const yr = parseInt(parts.find(p => p.type === 'year')?.value || now.getFullYear(), 10);
    const curMonth = monthNames[mIdx] || 'November';
    this.matrixMonth = curMonth;
    this.matrixYear = yr || 2026;
    this.editorMonth = curMonth;
    this.editorYear = yr || 2026;

    const mSelect = document.getElementById('matrix-month');
    const ySelect = document.getElementById('matrix-year');
    if (mSelect) mSelect.value = this.matrixMonth;
    if (ySelect) ySelect.value = String(this.matrixYear);
  },

  async init() {
    this.initCurrentPeriod();
    this.startClock();
    this.initDateSelector();
    this.setupEventListeners();
    this.checkAuth();
  },

  async checkAuth() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.authenticated && data.user) {
          this.currentUser = data.user;
          localStorage.setItem('mod_auth_user', JSON.stringify(data.user));
          this.updateUserProfileUI();
          this.hideLoginOverlay();
          this.loadInitialData();
          return;
        }
      }
    } catch (e) {
      console.warn('Auth check failed:', e.message);
    }

    // Not authenticated -> require real login
    localStorage.removeItem('mod_auth_user');
    this.currentUser = null;
    this.showLoginOverlay();
  },

  showLoginOverlay() {
    // Dedicated login page — redirect cleanly instead of mixing with dashboard
    if (window.location.pathname !== '/login') {
      window.location.replace('/login');
    }
  },

  hideLoginOverlay() {
    // No-op: login now lives on standalone /login page
  },

  async loadInitialData() {
    this.setStatus('⚡ Memuat dashboard & data jadwal...', 'working');
    this.setProgress(30);

    // Load all data in parallel for instant page render (<50ms)
    const tasks = [
      this.loadConfig(),
      this.loadDutyData(),
      this.loadMatrixData(),
      this.loadMasterOfficers(),
      this.loadLogs(),
      this.loadScheduleSwaps()
    ];
    if (this.currentUser && this.currentUser.role === 'admin') {
      tasks.push(this.loadUsersList());
    }
    await Promise.allSettled(tasks);

    this.setProgress(100, false);
    this.updateStatusPills();
    this.setStatus('🟢 Sistem Siap (Data Terkini & Live)', 'ready');
  },

  setStatus(text, state = 'ready') {
    const textEl = document.getElementById('status-action-text');
    const dotEl = document.getElementById('status-pulse-dot');
    if (textEl) textEl.innerText = text;
    if (dotEl) {
      dotEl.className = 'status-pulse-dot';
      if (state === 'working') dotEl.classList.add('working');
      else if (state === 'error') dotEl.classList.add('error');
    }
  },

  setProgress(percent, active = true) {
    const bar = document.getElementById('global-progress-bar');
    if (!bar) return;
    if (active) {
      bar.classList.add('active');
      bar.style.width = `${percent}%`;
    } else {
      bar.style.width = '100%';
      setTimeout(() => {
        bar.classList.remove('active');
        bar.style.width = '0%';
      }, 300);
    }
  },

  updateStatusPills() {
    const sheetPill = document.getElementById('pill-sheet-status');
    const waPill = document.getElementById('pill-wa-status');
    const cronPill = document.getElementById('pill-cron-status');
    
    const setGSheetBadge = document.getElementById('settings-badge-gsheet');
    const setWaBadge = document.getElementById('settings-badge-wa');
    const setCronBadge = document.getElementById('settings-badge-cron');

    if (sheetPill && this.config && this.config.spreadsheet) {
      const sheetTxt = `📊 GSheet: ${this.config.spreadsheet.activeSheetName || 'Aktif'}`;
      sheetPill.innerText = sheetTxt;
      if (setGSheetBadge) setGSheetBadge.innerText = sheetTxt;
    }
    if (waPill && this.config && this.config.waGateway) {
      const target = (this.config.waGateway.targetNumber || '').split('@')[0];
      const waTxt = `🤖 WA: ${this.config.waGateway.enabled ? 'Aktif' : 'Nonaktif'} (${target || 'Grup'})`;
      waPill.innerText = waTxt;
      if (setWaBadge) setWaBadge.innerText = waTxt;
    }
    if (cronPill && this.config && this.config.schedules) {
      const t1 = this.config.schedules.MOD1?.time || '08:00';
      const t2 = this.config.schedules.MOD2?.time || '15:00';
      const t12 = this.config.schedules.MOD12?.time || '08:00';
      const tm = this.config.schedules.MOD?.time || '17:00';
      const cronTxt = `⏰ Cron (4 Shift): MOD1 ${t1}, MOD2 ${t2}, MOD1&2 ${t12}, MOD ${tm} WIB`;
      cronPill.innerText = cronTxt;
      if (setCronBadge) setCronBadge.innerText = '⏰ Cron: 4 Shift Aktif';
    }
  },

  setupEventListeners() {
    // Tab Switching
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const tabId = btn.getAttribute('data-tab');
        this.switchTab(tabId);
        if (tabId === 'tab-editor') {
          this.loadEditorData();
        } else if (tabId === 'tab-officers') {
          this.loadMasterOfficers();
        } else if (tabId === 'tab-settings') {
          this.loadUsersList();
        } else if (tabId === 'tab-swaps') {
          this.loadScheduleSwaps(true);
        }
      });
    });

    // Date selector
    const dateInput = document.getElementById('date-selector');
    if (dateInput) {
      dateInput.addEventListener('change', (e) => {
        if (e.target.value) {
          this.currentDate = new Date(e.target.value);
          this.loadDutyData();
        }
      });
    }

    const btnToday = document.getElementById('btn-today');
    if (btnToday) {
      btnToday.addEventListener('click', () => {
        this.currentDate = new Date();
        this.initDateSelector();
        this.loadDutyData();
      });
    }

    const btnTomorrow = document.getElementById('btn-tomorrow');
    if (btnTomorrow) {
      btnTomorrow.addEventListener('click', () => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        this.currentDate = tomorrow;
        this.initDateSelector();
        this.loadDutyData();
      });
    }

    // Sync button
    const btnSync = document.getElementById('btn-sync-sheet');
    if (btnSync) {
      btnSync.addEventListener('click', () => {
        this.syncGoogleSheets();
      });
    }


    // Search Master Officers
    const offSearch = document.getElementById('officer-search');
    if (offSearch) {
      offSearch.addEventListener('input', (e) => {
        this.filterMasterOfficers(e.target.value);
      });
    }

    // Refresh Logs
    const btnRefreshLogs = document.getElementById('btn-refresh-logs');
    if (btnRefreshLogs) {
      btnRefreshLogs.addEventListener('click', () => {
        this.loadLogs();
      });
    }

    // Send Preview Button
    const btnSendPreview = document.getElementById('btn-send-preview');
    if (btnSendPreview) {
      btnSendPreview.addEventListener('click', () => {
        this.openSendModal(this.selectedShift);
      });
    }

    // Confirm Send in Modal
    const btnModalConfirm = document.getElementById('btn-modal-confirm-send');
    if (btnModalConfirm) {
      btnModalConfirm.addEventListener('click', () => {
        this.executeSendShift(this.pendingModalShift);
      });
    }

    // Broadcast Submit
    const btnBroadcast = document.getElementById('btn-submit-broadcast');
    if (btnBroadcast) {
      btnBroadcast.addEventListener('click', () => {
        this.sendCustomBroadcast();
      });
    }

    // Settings Save
    const btnSaveSettings = document.getElementById('btn-save-settings');
    if (btnSaveSettings) {
      btnSaveSettings.addEventListener('click', () => {
        this.saveConfig();
      });
    }

    // Master Officers: Open Add Modal
    const btnOpenAddOfficer = document.getElementById('btn-open-add-officer');
    if (btnOpenAddOfficer) {
      btnOpenAddOfficer.addEventListener('click', () => {
        this.openAddOfficerModal();
      });
    }

    // Editor: Add officer modal button
    const btnAddOffModal = document.getElementById('btn-add-officer-modal');
    if (btnAddOffModal) {
      btnAddOffModal.addEventListener('click', () => {
        this.openAddOfficerModal();
      });
    }

    // Modal Officer: Save button
    const btnSaveOff = document.getElementById('btn-save-new-officer');
    if (btnSaveOff) {
      btnSaveOff.addEventListener('click', () => {
        this.saveOfficerMaster();
      });
    }

    // Editor: Auto generate
    const btnAutoGen = document.getElementById('btn-auto-generate-schedule');
    if (btnAutoGen) {
      btnAutoGen.addEventListener('click', () => {
        this.autoGenerateSchedule();
      });
    }

    // Editor: Save schedule
    const btnSaveEditor = document.getElementById('btn-save-editor-schedule');
    if (btnSaveEditor) {
      btnSaveEditor.addEventListener('click', () => {
        this.saveEditorSchedule();
      });
    }

    // Matrix: Month & Year change
    const mSelect = document.getElementById('matrix-month');
    const ySelect = document.getElementById('matrix-year');
    if (mSelect) {
      mSelect.addEventListener('change', () => {
        const m = mSelect.value;
        const y = document.getElementById('matrix-year')?.value || 2026;
        this.loadMatrixData(m, y, false);
      });
    }
    if (ySelect) {
      ySelect.addEventListener('change', () => {
        const m = document.getElementById('matrix-month')?.value || 'October';
        const y = ySelect.value;
        this.loadMatrixData(m, y, false);
      });
    }

    // Matrix: Load month button
    const btnMatrixLoad = document.getElementById('btn-matrix-load');
    if (btnMatrixLoad) {
      btnMatrixLoad.addEventListener('click', () => {
        const m = document.getElementById('matrix-month')?.value || 'October';
        const y = document.getElementById('matrix-year')?.value || 2026;
        this.loadMatrixData(m, y, true);
      });
    }

    // Matrix: Refresh button
    const btnRefreshMatrix = document.getElementById('btn-refresh-matrix');
    if (btnRefreshMatrix) {
      btnRefreshMatrix.addEventListener('click', () => {
        const m = document.getElementById('matrix-month')?.value || 'October';
        const y = document.getElementById('matrix-year')?.value || 2026;
        this.loadMatrixData(m, y, true);
      });
    }

    // Matrix: Search input
    const matrixSearch = document.getElementById('matrix-search');
    if (matrixSearch) {
      matrixSearch.addEventListener('input', (e) => {
        this.filterMatrixTable(e.target.value);
      });
    }

    // Modal Confirmation Action: Proceed button
    const btnModalActionConfirm = document.getElementById('btn-modal-action-confirm');
    if (btnModalActionConfirm) {
      btnModalActionConfirm.addEventListener('click', () => {
        if (typeof this.pendingConfirmCallback === 'function') {
          this.pendingConfirmCallback();
        }
      });
    }

    // Editor: Export CSV
    const btnExportCsv = document.getElementById('btn-export-csv');
    if (btnExportCsv) {
      btnExportCsv.addEventListener('click', () => {
        this.exportCsv();
      });
    }

    // Template selector change
    const tmplSelect = document.getElementById('cfg-template-select');
    if (tmplSelect) {
      tmplSelect.addEventListener('change', (e) => {
        this.switchTemplate(e.target.value);
      });
    }

    // Template text change
    const tmplText = document.getElementById('cfg-template-text');
    if (tmplText) {
      tmplText.addEventListener('input', (e) => {
        const selected = document.getElementById('cfg-template-select')?.value || this.currentTemplateKey || 'MOD1';
        if (!this.config) this.config = {};
        if (!this.config.messageTemplates) this.config.messageTemplates = {};
        this.config.messageTemplates[selected] = e.target.value;
        this.updateWhatsAppPreview();
      });
    }

    // Test Sheet Button
    const btnTestSheet = document.getElementById('btn-test-sheet');
    if (btnTestSheet) {
      btnTestSheet.addEventListener('click', () => {
        this.testGoogleSheetConnection();
      });
    }

    // Copy Service Email Button
    const btnCopyEmail = document.getElementById('btn-copy-service-email');
    if (btnCopyEmail) {
      btnCopyEmail.addEventListener('click', () => {
        const emailEl = document.getElementById('system-service-email');
        if (emailEl) {
          navigator.clipboard.writeText(emailEl.innerText.trim()).then(() => {
            this.showToast('📋 Email sistem berhasil disalin ke clipboard!', 'success');
          }).catch(() => {
            this.showToast('Gagal menyalin, silakan pilih teks secara manual.', 'error');
          });
        }
      });
    }

    // Toggle Password Visibility in Login Form
    const btnTogglePwd = document.getElementById('btn-toggle-pwd');
    if (btnTogglePwd) {
      btnTogglePwd.addEventListener('click', () => {
        const pwdInput = document.getElementById('login-password');
        if (pwdInput) {
          pwdInput.type = pwdInput.type === 'password' ? 'text' : 'password';
        }
      });
    }

    // User Profile Dropdown & Modal Open Click Delegation
    document.addEventListener('click', (e) => {
      const target = e.target;
      const dropdownMenu = document.getElementById('user-dropdown-menu');

      // Click on Profile button -> toggle dropdown
      if (target.closest('#btn-user-profile')) {
        e.preventDefault();
        e.stopPropagation();
        this.toggleUserDropdown();
        return;
      }

      // Click on Change Password item
      if (target.closest('#btn-open-change-pwd')) {
        e.preventDefault();
        e.stopPropagation();
        this.openChangePasswordModal();
        return;
      }

      // Click on User Management item
      if (target.closest('#btn-open-user-mgmt')) {
        e.preventDefault();
        e.stopPropagation();
        this.openUsersManagementModal();
        return;
      }

      // Click on Logout item
      if (target.closest('#btn-logout')) {
        e.preventDefault();
        e.stopPropagation();
        this.logout();
        return;
      }

      // Clicking outside user dropdown closes it
      if (!target.closest('#user-dropdown-container')) {
        this.hideUserDropdown();
      }
    });

    // Close modals when clicking directly on dark backdrop
    document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          this.closeModal(backdrop.id);
        }
      });
    });

    // Submit Change Password
    const btnSubmitChangePwd = document.getElementById('btn-submit-change-pwd');
    if (btnSubmitChangePwd) {
      btnSubmitChangePwd.addEventListener('click', () => {
        this.submitChangePassword();
      });
    }

    // User Management: Open Create Modal
    const btnOpenCreateUser = document.getElementById('btn-open-create-user');
    if (btnOpenCreateUser) {
      btnOpenCreateUser.addEventListener('click', () => {
        this.openCreateUserModal();
      });
    }

    // User Form: Save User
    const btnSaveUserForm = document.getElementById('btn-save-user-form');
    if (btnSaveUserForm) {
      btnSaveUserForm.addEventListener('click', () => {
        this.saveUserForm();
      });
    }

    // Reset Password: Submit
    const btnSubmitResetPwd = document.getElementById('btn-submit-reset-pwd');
    if (btnSubmitResetPwd) {
      btnSubmitResetPwd.addEventListener('click', () => {
        this.submitResetUserPwd();
      });
    }
  },

  startClock() {
    const update = () => {
      const now = new Date();
      const options = { 
        weekday: 'long', 
        year: 'numeric', 
        month: 'long', 
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'Asia/Jakarta'
      };
      const formatted = new Intl.DateTimeFormat('id-ID', options).format(now);
      const clockEl = document.getElementById('current-datetime-display');
      if (clockEl) {
        clockEl.innerText = `🕒 ${formatted} WIB`;
      }
    };
    update();
    setInterval(update, 1000);
  },

  formatDateWIB(dateObj = this.currentDate) {
    if (typeof dateObj === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateObj)) return dateObj;
      dateObj = new Date(dateObj);
    }
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(dateObj);
  },

  initDateSelector() {
    const wibDateStr = this.formatDateWIB(this.currentDate);
    const input = document.getElementById('date-selector');
    if (input) {
      input.value = wibDateStr;
    }
  },

  switchTab(tabId) {
    if (tabId === 'tab-settings' && this.currentUser && this.currentUser.role !== 'admin') {
      this.showToast('Hanya Administrator yang dapat mengakses menu Pengaturan.', 'error');
      tabId = 'tab-today';
    }

    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });
    document.querySelectorAll('.tab-pane').forEach(pane => {
      pane.classList.toggle('active', pane.id === tabId);
    });

    const titles = {
      'tab-today': 'Jadwal Hari Ini & Pengiriman WA',
      'tab-editor': 'Buat & Edit Jadwal MOD',
      'tab-officers': 'Data Master Karyawan',
      'tab-matrix': 'Kalender Matrix Jadwal MOD',
      'tab-broadcast': 'Kirim Pesan Manual / Pengumuman',
      'tab-logs': 'Riwayat Log Pengiriman',
      'tab-swaps': 'Laporan Penukaran Jadwal (Schedule Change)',
      'tab-settings': 'Pengaturan Sistem & Cron'
    };
    const titleEl = document.getElementById('page-title');
    if (titleEl) {
      titleEl.innerText = titles[tabId] || 'MOD Dispatcher';
    }
  },

  async loadConfig() {
    try {
      const res = await fetch('/api/config');
      this.config = await res.json();
      
      // Populate fields in Settings tab
      if (this.config.spreadsheet) {
        const sheetUrlEl = document.getElementById('cfg-sheet-url');
        if (sheetUrlEl) sheetUrlEl.value = this.config.spreadsheet.sheetUrl || this.config.spreadsheet.spreadsheetId || '';
        
        const webhookEl = document.getElementById('cfg-script-webhook');
        if (webhookEl) webhookEl.value = this.config.spreadsheet.scriptWebhookUrl || '';
        
        const sheetNameEl = document.getElementById('cfg-sheet-name');
        if (sheetNameEl) sheetNameEl.value = this.config.spreadsheet.activeSheetName || (this.matrixMonth + ' ' + this.matrixYear);
      }

      if (this.config.waGateway) {
        const waUrlEl = document.getElementById('cfg-wa-url');
        if (waUrlEl) waUrlEl.value = this.config.waGateway.apiUrl || '';

        const waKeyEl = document.getElementById('cfg-wa-key');
        if (waKeyEl) {
          waKeyEl.value = this.config.waGateway.apiKey || '';
          if (this.config.waGateway.hasApiKey) {
            waKeyEl.placeholder = 'Biarkan bertanda •••• atau kosong untuk tetap pakai API Key saat ini';
          }
        }

        const waSessionEl = document.getElementById('cfg-wa-session');
        if (waSessionEl) waSessionEl.value = this.config.waGateway.sessionId || '';

        const waTargetEl = document.getElementById('cfg-wa-target');
        if (waTargetEl) waTargetEl.value = this.config.waGateway.targetNumber || '';

        const waEnabledEl = document.getElementById('cfg-wa-enabled');
        if (waEnabledEl) waEnabledEl.checked = !!this.config.waGateway.enabled;

        const broadcastTargetEl = document.getElementById('broadcast-target');
        if (broadcastTargetEl) broadcastTargetEl.value = this.config.waGateway.targetNumber || 'Belum diatur';
      }

      if (this.config.schedules) {
        const mod1Time = this.config.schedules.MOD1?.time || '08:00';
        const mod2Time = this.config.schedules.MOD2?.time || '15:00';
        const mod12Time = this.config.schedules.MOD12?.time || '08:00';
        const modTime = this.config.schedules.MOD?.time || '17:00';

        const tMod1 = document.getElementById('cfg-time-mod1');
        if (tMod1) tMod1.value = mod1Time;

        const tMod2 = document.getElementById('cfg-time-mod2');
        if (tMod2) tMod2.value = mod2Time;

        const tMod12 = document.getElementById('cfg-time-mod12');
        if (tMod12) tMod12.value = mod12Time;

        const tMod = document.getElementById('cfg-time-mod');
        if (tMod) tMod.value = modTime;

        const cMod1 = document.getElementById('cron-time-mod1');
        if (cMod1) cMod1.innerText = `${mod1Time} WIB`;

        const cMod2 = document.getElementById('cron-time-mod2');
        if (cMod2) cMod2.innerText = `${mod2Time} WIB`;

        const cMod12 = document.getElementById('cron-time-mod12');
        if (cMod12) cMod12.innerText = `${mod12Time} WIB`;

        const cMod = document.getElementById('cron-time-mod');
        if (cMod) cMod.innerText = `${modTime} WIB`;

        const cardMod1 = document.getElementById('card-time-mod1');
        if (cardMod1) cardMod1.innerText = `${mod1Time} WIB`;

        const cardMod2 = document.getElementById('card-time-mod2');
        if (cardMod2) cardMod2.innerText = `${mod2Time} WIB`;

        const cardMod12 = document.getElementById('card-time-mod12');
        if (cardMod12) cardMod12.innerText = `${mod12Time} WIB`;

        const cardMod = document.getElementById('card-time-mod');
        if (cardMod) cardMod.innerText = `${modTime} WIB`;
      }
      
      const currentSelectedTemplate = document.getElementById('cfg-template-select')?.value || 'MOD1';
      this.populateTemplateText(currentSelectedTemplate);
    } catch (e) {
      console.error('Failed to load config:', e);
    }
  },

  switchTemplate(newShiftKey) {
    const textEl = document.getElementById('cfg-template-text');
    if (this.currentTemplateKey && textEl) {
      if (!this.config) this.config = {};
      if (!this.config.messageTemplates) this.config.messageTemplates = {};
      this.config.messageTemplates[this.currentTemplateKey] = textEl.value;
    }
    this.currentTemplateKey = newShiftKey;
    this.populateTemplateText(newShiftKey);
    this.updateWhatsAppPreview();
  },

  populateTemplateText(shiftKey) {
    this.currentTemplateKey = shiftKey;
    const selectEl = document.getElementById('cfg-template-select');
    if (selectEl && selectEl.value !== shiftKey) {
      selectEl.value = shiftKey;
    }
    const templates = (this.config && this.config.messageTemplates) || {};
    const textEl = document.getElementById('cfg-template-text');
    if (textEl) {
      textEl.value = templates[shiftKey] || '';
    }
  },

  async loadDutyData(force = false) {
    try {
      const dateStr = this.formatDateWIB();
      const res = await fetch(`/api/schedule/duty?date=${dateStr}${force ? '&force=true' : ''}`);
      const data = await res.json();
      this.cachedDuty = data.duty;

      const sourceLabel = document.getElementById('sheet-source-label');
      if (sourceLabel) {
        sourceLabel.innerText = data.source === 'live_google_sheet' ? '🟢 Google Sheets (Live)' : '🟡 Data SQLite Aktif';
      }

      const alertBanner = document.getElementById('alert-banner');
      if (alertBanner) {
        if (data.syncWarning) {
          alertBanner.innerText = `ℹ️ ${data.syncWarning}`;
          alertBanner.classList.remove('hidden');
        } else {
          alertBanner.classList.add('hidden');
        }
      }

      this.renderDutyCards(data.duty);
      this.updateWhatsAppPreview();
    } catch (e) {
      console.error('Failed to load duty data:', e);
    }
  },

  renderDutyCards(duty) {
    const renderList = (elementId, officers, emptyText) => {
      const container = document.getElementById(elementId);
      if (!container) return;
      if (!officers || officers.length === 0) {
        container.innerHTML = `<div class="no-officer">${emptyText}</div>`;
        return;
      }
      container.innerHTML = officers.map(o => {
        const isDouble = /^MOD\s*1\s*[&\/+]\s*2$/i.test(String(o.shift || '').trim());
        const doubleTag = isDouble ? ' <span class="matrix-badge-mod12" title="Full Day 09:00 - 23:00 WIB">MOD 1&amp;2</span>' : '';
        return `
        <div class="officer-item">
          <div class="officer-avatar">${(o.name || 'P').charAt(0).toUpperCase()}</div>
          <div class="officer-details">
            <h4>${o.name}${doubleTag}</h4>
            <p>${o.role}</p>
          </div>
        </div>
      `;
      }).join('');
    };

    renderList('list-mod1', duty?.MOD1, 'Tidak ada petugas MOD 1 pada tanggal ini');
    renderList('list-mod2', duty?.MOD2, 'Tidak ada petugas MOD 2 pada tanggal ini');
    renderList('list-mod12', duty?.MOD12, 'Tidak ada petugas MOD 1 & 2 pada tanggal ini');
    renderList('list-mod', duty?.MOD, 'Tidak ada petugas MOD pada tanggal ini');
  },

  switchPreviewShift(shiftKey) {
    this.selectedShift = shiftKey;
    document.querySelectorAll('.preview-toggle-group .btn-chip').forEach(chip => {
      const ds = chip.getAttribute('data-shift');
      chip.classList.toggle('active', ds ? ds === shiftKey : (shiftKey === 'ALL' && chip.innerText.includes('Semua')));
    });
    this.updateWhatsAppPreview();
  },

  async updateWhatsAppPreview() {
    if (!this.cachedDuty) return;
    try {
      const dateStr = this.formatDateWIB();
      const res = await fetch('/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shift: this.selectedShift, date: dateStr })
      });
      const data = await res.json();
      const previewText = document.getElementById('wa-preview-text');
      if (previewText) {
        previewText.innerText = data.message || 'Pesan kosong';
      }
      
      const schedules = (this.config && this.config.schedules) || {};
      const timeMap = {
        'MOD1': schedules.MOD1?.time || '08:00',
        'MOD2': schedules.MOD2?.time || '15:00',
        'MOD12': schedules.MOD12?.time || '08:00',
        'MOD': schedules.MOD?.time || '17:00',
        'ALL': '08:00'
      };
      const previewTime = document.getElementById('wa-preview-time');
      if (previewTime) {
        previewTime.innerText = timeMap[this.selectedShift] || '09:00';
      }
    } catch (e) {
      console.error('Failed to preview message:', e);
    }
  },

  async syncGoogleSheets() {
    const btn = document.getElementById('btn-sync-sheet');
    if (!btn) return;
    const originalText = btn.innerHTML;
    btn.innerHTML = '🔄 Menyinkronkan...';
    btn.disabled = true;
    this.setStatus('🔄 Menghubungi Google Sheets & menyinkronkan data bulan berjalan & bulan berikutnya...', 'working');
    this.setProgress(30);

    try {
      const nextInfo = this.getNextMonthPeriod();
      const currentSheetName = nextInfo.currentSheetName;
      const nextSheetName = nextInfo.sheetName;

      this.setProgress(50);
      const res = await fetch('/api/schedule/sync', { 
        method: 'POST', 
        headers: { 'Content-Type': 'application/json' }, 
        body: JSON.stringify({ 
          sheetName: currentSheetName,
          nextSheetName: nextSheetName
        }) 
      });
      const data = await res.json();
      if (data.success) {
        this.setProgress(80);
        // Clear in-memory drafts so fresh Google Sheet data is applied
        this.editorDrafts = {};

        this.showToast(`✅ Berhasil disinkronkan dari Google Sheets (${currentSheetName} & ${nextSheetName})!`, 'success');
        this.setStatus(`✅ Google Sheets live (${currentSheetName} & ${nextSheetName}) berhasil disinkronkan`, 'ready');

        // Force reload duty data, matrix data, and editor data!
        await this.loadDutyData(true);
        await this.loadMatrixData(this.matrixMonth, this.matrixYear, true);
        if (typeof this.loadEditorData === 'function') {
          await this.loadEditorData(true);
        }
        this.setProgress(100, false);
      } else {
        this.showToast(`Gagal sinkron: ${data.error}`, 'error');
        this.setStatus(`❌ Gagal sinkronisasi: ${data.error}`, 'error');
        this.setProgress(100, false);
      }
    } catch (e) {
      this.showToast(`Error sinkronisasi: ${e.message}`, 'error');
      this.setStatus(`❌ Error sinkronisasi: ${e.message}`, 'error');
      this.setProgress(100, false);
    } finally {
      btn.innerHTML = originalText;
      btn.disabled = false;
    }
  },

  async loadMatrixData(month = null, year = null, force = false) {
    if (month) this.matrixMonth = month;
    if (year) this.matrixYear = parseInt(year, 10);

    const mSelect = document.getElementById('matrix-month');
    const ySelect = document.getElementById('matrix-year');
    if (mSelect && mSelect.value !== this.matrixMonth) mSelect.value = this.matrixMonth;
    if (ySelect && parseInt(ySelect.value, 10) !== this.matrixYear) ySelect.value = this.matrixYear;

    const tbody = document.getElementById('matrix-tbody');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="35" class="text-center py-4">⏳ Memuat kalender matrix ${this.matrixMonth} ${this.matrixYear}...</td></tr>`;
    }

    try {
      const sheetName = `${this.matrixMonth} ${this.matrixYear}`;
      const url = `/api/schedule/current?sheet=${encodeURIComponent(sheetName)}${force ? '&force=true' : ''}`;
      const res = await fetch(url);
      const data = await res.json();
      this.cachedMatrix = data;
      this.renderMatrixTable(data);
      if (force && data.officers && data.officers.length > 0) {
        const srcLabel = data.source === 'live_google_sheet' ? 'Google Sheets' : 'Database';
        this.showToast(`✅ Jadwal ${this.matrixMonth} ${this.matrixYear} berhasil dimuat dari ${srcLabel}!`, 'success');
      }
    } catch (e) {
      console.error('Failed to load matrix:', e);
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="35" class="text-center py-4 text-danger">Gagal memuat jadwal: ${e.message}</td></tr>`;
      }
    }
  },

  renderMatrixTable(data) {
    const rawOfficers = data.officers || [];
    const officers = this.sortOfficersByLevel(rawOfficers);
    const daysTr = document.getElementById('matrix-head-days');
    const datesTr = document.getElementById('matrix-head-dates');
    const tbody = document.getElementById('matrix-tbody');

    if (!daysTr || !datesTr || !tbody) return;

    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthNamesId = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    
    let targetMonth = this.matrixMonth || 'October';
    let targetYear = this.matrixYear || 2026;

    if (data.sheetName) {
      const parts = data.sheetName.split(' ');
      if (parts.length >= 2 && monthNames.includes(parts[0])) {
        targetMonth = parts[0];
        targetYear = parseInt(parts[1], 10) || targetYear;
      }
    }

    const monthIdx = monthNames.indexOf(targetMonth) !== -1 ? monthNames.indexOf(targetMonth) : 9;
    const daysInMonth = new Date(targetYear, monthIdx + 1, 0).getDate();
    const indMonthName = monthNamesId[monthIdx] || targetMonth;
    const dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

    // Headers
    let headHtml = `<th class="col-officer-no">No</th><th class="col-officer-name">Nama Petugas</th><th class="col-officer-role">Jabatan</th>`;

    for (let d = 1; d <= 31; d++) {
      if (d <= daysInMonth) {
        const dateObj = new Date(targetYear, monthIdx, d);
        const dayStr = dayNames[dateObj.getDay()];
        const isWeekend = (dateObj.getDay() === 0 || dateObj.getDay() === 6);
        const style = isWeekend ? 'style="color:#f43f5e;"' : '';
        headHtml += `<th ${style} title="${dayStr}, ${d} ${indMonthName}">${String(d).padStart(2, '0')}<br><small>${dayStr}</small></th>`;
      } else {
        headHtml += `<th style="opacity:0.3">-</th>`;
      }
    }
    headHtml += `<th class="col-total">Total</th>`;

    if (daysTr) daysTr.innerHTML = headHtml;
    if (datesTr) {
      datesTr.innerHTML = '';
      datesTr.style.display = 'none';
    }

    const tfoot = document.getElementById('matrix-tfoot');

    if (officers.length === 0) {
      tbody.innerHTML = `<tr><td colspan="36" class="text-center py-4">Belum ada data jadwal untuk ${indMonthName} ${targetYear}. Silakan buka tab "Buat & Edit Jadwal" untuk membuatnya.</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      return;
    }

    const dailyCounts = Array(32).fill(0);
    let grandTotal = 0;

    tbody.innerHTML = officers.map((o, idx) => {
      let shiftCells = '';
      let totalCount = 0;
      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const s = o.shifts ? o.shifts[d] : null;
          if (s) {
            const normS = String(s).replace(/\s+/g, ' ').trim().toUpperCase();
            const isDouble = /^MOD\s*1\s*[&\/+]\s*2$/.test(normS);
            const weight = isDouble ? 2 : 1;
            totalCount += weight;
            dailyCounts[d] += weight;
            grandTotal += weight;
            let badgeClass = 'matrix-badge-mod';
            let displayLabel = normS;
            if (isDouble) {
              badgeClass = 'matrix-badge-mod12';
              displayLabel = 'MOD 1&2';
            } else if (normS === 'MOD1') {
              badgeClass = 'matrix-badge-mod1';
            } else if (normS === 'MOD2') {
              badgeClass = 'matrix-badge-mod2';
            }
            shiftCells += `<td><span class="${badgeClass}" title="${isDouble ? 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)' : displayLabel}">${displayLabel}</span></td>`;
          } else {
            shiftCells += `<td></td>`;
          }
        } else {
          shiftCells += `<td style="opacity:0.2">-</td>`;
        }
      }

      return `
        <tr data-name="${(o.name || '').toLowerCase()}">
          <td class="col-officer-no text-center">${idx + 1}</td>
          <td class="col-officer-name">
            <strong class="officer-name-title">${o.name}</strong>
          </td>
          <td class="col-officer-role">${o.role || '-'}</td>
          ${shiftCells}
          <td class="text-center"><strong>${totalCount}</strong></td>
        </tr>
      `;
    }).join('');

    if (tfoot) {
      let summaryDailyCells = '';
      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const c = dailyCounts[d];
          const badgeClass = c > 1 ? 'matrix-count-badge multi-duty' : (c > 0 ? 'matrix-count-badge has-duty' : 'matrix-count-badge');
          summaryDailyCells += `<td><span class="${badgeClass}" title="Total ${c} petugas pada tanggal ${d}">${c}</span></td>`;
        } else {
          summaryDailyCells += `<td style="opacity:0.2">-</td>`;
        }
      }

      tfoot.innerHTML = `
        <tr class="matrix-summary-row">
          <td class="col-officer-no text-center">-</td>
          <td class="col-officer-name"><strong>JUMLAH MOD</strong></td>
          <td class="col-officer-role"><span class="text-muted text-xs">Total Harian</span></td>
          ${summaryDailyCells}
          <td class="text-center"><strong>${grandTotal}</strong></td>
        </tr>
      `;
    }
  },

  filterMatrixTable(query) {
    const q = (query || '').toLowerCase().trim();
    document.querySelectorAll('#matrix-tbody tr').forEach(tr => {
      const name = tr.getAttribute('data-name') || '';
      tr.style.display = name.includes(q) ? '' : 'none';
    });
  },

  openShareLinkModal() {
    const shareUrl = `${window.location.origin}/jadwal`;
    const inputEl = document.getElementById('inp-share-url');
    const previewEl = document.getElementById('txt-share-preview');

    if (inputEl) inputEl.value = shareUrl;

    const waMsg = `🏨 *PORTAL JADWAL MANAGER ON DUTY (MOD)*\n━━━━━━━━━━━━━━━━━━━━━━━━━━\nLihat jadwal shift harian dan kalender matrix bulanan lengkap secara online melalui tautan berikut:\n\n🔗 ${shareUrl}\n\n_(Dapat dibuka langsung di HP)_\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n_Sistem Informasi MOD Dafam Hotel_`;

    if (previewEl) previewEl.value = waMsg;

    this.openModal('modal-share-link');
  },

  copyShareUrl() {
    const shareUrl = `${window.location.origin}/jadwal`;
    navigator.clipboard.writeText(shareUrl).then(() => {
      this.showToast('📋 Link portal HP berhasil disalin ke clipboard!', 'success');
    }).catch(() => {
      const el = document.getElementById('inp-share-url');
      if (el) { el.select(); document.execCommand('copy'); }
      this.showToast('📋 Link portal HP berhasil disalin!', 'success');
    });
  },

  copyShareWhatsAppText() {
    const previewEl = document.getElementById('txt-share-preview');
    const text = previewEl ? previewEl.value : `${window.location.origin}/jadwal`;
    navigator.clipboard.writeText(text).then(() => {
      this.showToast('📋 Pesan WhatsApp berhasil disalin ke clipboard!', 'success');
    }).catch(() => {
      if (previewEl) { previewEl.select(); document.execCommand('copy'); }
      this.showToast('📋 Pesan WhatsApp berhasil disalin!', 'success');
    });
  },

  openShareToWhatsAppDirect() {
    const previewEl = document.getElementById('txt-share-preview');
    const text = previewEl ? previewEl.value : `${window.location.origin}/jadwal`;
    const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(waUrl, '_blank');
  },

  escapeHtmlCs(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  getWibTodayParts() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric'
    }).formatToParts(now);
    return {
      year: parseInt(parts.find(p => p.type === 'year')?.value || now.getFullYear(), 10),
      monthIdx: parseInt(parts.find(p => p.type === 'month')?.value || (now.getMonth() + 1), 10) - 1,
      day: parseInt(parts.find(p => p.type === 'day')?.value || now.getDate(), 10)
    };
  },

  getActiveSchedulePeriod() {
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthNamesId = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const monthShortId = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

    let targetMonth = this.matrixMonth || 'October';
    let targetYear = parseInt(this.matrixYear, 10) || 2026;

    if (this.cachedMatrix && this.cachedMatrix.sheetName) {
      const parts = String(this.cachedMatrix.sheetName).trim().split(/\s+/);
      if (parts.length >= 2 && monthNames.includes(parts[0])) {
        targetMonth = parts[0];
        targetYear = parseInt(parts[1], 10) || targetYear;
      }
    }

    const mIdx = monthNames.indexOf(targetMonth) !== -1 ? monthNames.indexOf(targetMonth) : 9;
    const daysInMonth = new Date(targetYear, mIdx + 1, 0).getDate();
    const wib = this.getWibTodayParts();
    const isPastMonth = (targetYear < wib.year) || (targetYear === wib.year && mIdx < wib.monthIdx);
    const isCurrentMonthYear = (targetYear === wib.year && mIdx === wib.monthIdx);
    const minDay = isCurrentMonthYear ? wib.day : 1;

    return {
      monthEn: monthNames[mIdx],
      monthId: monthNamesId[mIdx],
      monthShortId: monthShortId[mIdx],
      year: targetYear,
      mIdx,
      daysInMonth,
      sheetName: `${monthNames[mIdx]} ${targetYear}`,
      isPastMonth,
      isCurrentMonthYear,
      minDay
    };
  },

  getDetectedDatesForOfficer(officerName) {
    const results = [];
    if (!officerName) return results;

    const officers = (this.cachedMatrix && this.cachedMatrix.officers && this.cachedMatrix.officers.length > 0)
      ? this.cachedMatrix.officers
      : [];
    const cleanName = officerName.trim().toLowerCase();
    const officer = officers.find(o => (o.name || '').trim().toLowerCase() === cleanName);
    if (!officer || !officer.shifts) return results;

    const period = this.getActiveSchedulePeriod();
    if (period.isPastMonth) return results;

    const dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

    for (let d = 1; d <= period.daysInMonth; d++) {
      const shiftRaw = officer.shifts[d] || officer.shifts[String(d)];
      const shift = String(shiftRaw || '').trim();
      if (shift && d >= period.minDay) {
        const dObj = new Date(period.year, period.mIdx, d);
        const dayStr = dayNames[dObj.getDay()];
        const dateStr = `${period.year}-${String(period.mIdx + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const isFullDouble = this.isFullDoubleShift(shift);
        const normShift = isFullDouble ? 'MOD 1 & 2' : shift;
        results.push({
          day: d,
          dateStr,
          dayStr,
          shift: normShift,
          isFullDouble,
          shortLabel: `${d} ${period.monthShortId} (${normShift})`
        });
      }
    }
    return results;
  },

  buildOfficerOptionsHtml(officers, excludedName = '', placeholder = '-- Pilih Nama Petugas --') {
    const sorted = this.sortOfficersByLevel(officers || []);
    const exclLower = String(excludedName || '').trim().toLowerCase();

    const activeOpts = [];
    const emptyOpts = [];

    sorted.forEach(o => {
      const name = String(o.name || '').trim();
      if (!name) return;
      const detected = this.getDetectedDatesForOfficer(name);
      const isExcluded = Boolean(exclLower) && name.toLowerCase() === exclLower;

      if (detected.length > 0) {
        const previewDates = detected.slice(0, 3).map(x => x.shortLabel).join(', ');
        const extra = detected.length > 3 ? `, +${detected.length - 3} lainnya` : '';
        if (isExcluded) {
          activeOpts.push(`<option value="${this.escapeHtmlCs(name)}" disabled>${this.escapeHtmlCs(name)} — (Sudah dipilih di pihak lain)</option>`);
        } else {
          activeOpts.push(`<option value="${this.escapeHtmlCs(name)}">${this.escapeHtmlCs(name)} — ${this.escapeHtmlCs(previewDates + extra)}</option>`);
        }
      } else {
        emptyOpts.push(`<option value="" disabled>${this.escapeHtmlCs(name)} — (Tidak ada jadwal MOD tersisa)</option>`);
      }
    });

    let html = `<option value="">${this.escapeHtmlCs(placeholder)}</option>`;
    if (activeOpts.length > 0) {
      html += `<optgroup label="✅ Petugas dengan Jadwal MOD Aktif (${activeOpts.length})">${activeOpts.join('')}</optgroup>`;
    } else {
      html += '<option value="" disabled>⚠️ Tidak ada petugas dengan jadwal MOD tersisa di periode ini</option>';
    }
    if (emptyOpts.length > 0) {
      html += `<optgroup label="⛔ Tidak Ada Jadwal MOD Tersisa (${emptyOpts.length})">${emptyOpts.join('')}</optgroup>`;
    }
    return html;
  },

  refreshOfficerDropdowns(preserveSelection = true) {
    const appSelect = document.getElementById('cs-applicant');
    const targetSelect = document.getElementById('cs-target');
    const officers = (this.cachedMatrix && this.cachedMatrix.officers && this.cachedMatrix.officers.length > 0)
      ? this.cachedMatrix.officers
      : ((this.masterData && this.masterData.officers) ? this.masterData.officers : (this.scheduleData?.officers || []));

    const prevApp = preserveSelection ? (appSelect?.value || '') : '';
    const prevTarget = preserveSelection ? (targetSelect?.value || '') : '';

    if (appSelect) {
      appSelect.innerHTML = this.buildOfficerOptionsHtml(officers, prevTarget, '-- Pilih Nama Petugas Pemohon --');
      if (prevApp && Array.from(appSelect.options).some(o => o.value === prevApp && !o.disabled)) {
        appSelect.value = prevApp;
      }
    }
    if (targetSelect) {
      const currentApp = appSelect?.value || '';
      targetSelect.innerHTML = this.buildOfficerOptionsHtml(officers, currentApp, '-- Pilih Nama Petugas Pengganti --');
      if (prevTarget && prevTarget.toLowerCase() !== currentApp.toLowerCase() && Array.from(targetSelect.options).some(o => o.value === prevTarget && !o.disabled)) {
        targetSelect.value = prevTarget;
      }
    }

    const period = this.getActiveSchedulePeriod();
    const periodBadge = document.getElementById('cs-period-badge');
    if (periodBadge) {
      if (period.isPastMonth) {
        periodBadge.innerHTML = `<span>⚠️ Periode <strong>${this.escapeHtmlCs(period.monthId)} ${period.year}</strong> sudah berlalu — pilih bulan aktif di Matrix terlebih dahulu.</span>`;
      } else {
        const activeCount = (officers || []).filter(o => this.getDetectedDatesForOfficer(o.name).length > 0).length;
        periodBadge.innerHTML = `<span>📅 Deteksi otomatis dari jadwal: <strong>${this.escapeHtmlCs(period.monthId)} ${period.year}</strong></span><span>✅ ${activeCount} petugas terjadwal</span>`;
      }
    }
  },

  updateOfficerBadge(side) {
    const elId = side === 'p1' ? 'cs-applicant' : 'cs-target';
    const badgeId = `cs-${side}-badge`;
    const badgeEl = document.getElementById(badgeId);
    if (!badgeEl) return;

    const name = document.getElementById(elId)?.value.trim();
    if (!name) {
      badgeEl.innerHTML = '';
      badgeEl.classList.add('hidden');
      return;
    }

    const detected = this.getDetectedDatesForOfficer(name);
    if (detected.length > 0) {
      badgeEl.innerHTML = `<div class="cs-detected-dates"><span>📅 Jadwal MOD terdeteksi:</span>${detected.map(d => `<span class="cs-detected-chip ${d.isFullDouble ? 'chip-mod12' : ''}">${this.escapeHtmlCs(d.shortLabel)}</span>`).join('')}</div>`;
    } else {
      badgeEl.innerHTML = '<div class="cs-detected-dates" style="color:#fbbf24;">⚠️ Tidak ada jadwal MOD aktif di bulan ini</div>';
    }
    badgeEl.classList.remove('hidden');
  },

  async openChangeScheduleModal() {
    if (!this.sigPadsInitialized) {
      this.initSignaturePads();
      this.sigPadsInitialized = true;
    }

    if (!this.cachedMatrix || !Array.isArray(this.cachedMatrix.officers) || this.cachedMatrix.officers.length === 0) {
      await this.loadMatrixData(this.matrixMonth, this.matrixYear, false);
    }

    this.refreshOfficerDropdowns(false);

    // Reset all fields cleanly
    const dateFromEl = document.getElementById('cs-date-from');
    const dateToEl = document.getElementById('cs-date-to');
    if (dateFromEl) {
      dateFromEl.innerHTML = '<option value="">-- Pilih Nama Petugas Dahulu --</option>';
      dateFromEl.disabled = true;
      dateFromEl.classList.remove('cs-select-auto-locked');
    }
    if (dateToEl) {
      dateToEl.innerHTML = '<option value="">-- Pilih Nama Pengganti Dahulu --</option>';
      dateToEl.disabled = true;
      dateToEl.classList.remove('cs-select-auto-locked');
    }
    ['cs-date-from-hint', 'cs-date-to-hint', 'cs-date-from-2-hint', 'cs-date-to-2-hint'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.innerText = ''; el.classList.add('hidden'); el.classList.remove('hint-warn'); }
    });
    const df2Wrap = document.getElementById('cs-date-from-2-wrap');
    const dt2Wrap = document.getElementById('cs-date-to-2-wrap');
    const df2 = document.getElementById('cs-date-from-2');
    const dt2 = document.getElementById('cs-date-to-2');
    if (df2Wrap) df2Wrap.classList.add('hidden');
    if (dt2Wrap) dt2Wrap.classList.add('hidden');
    if (df2) df2.innerHTML = '<option value="">-- Opsional: Pilih Tanggal ke-2 --</option>';
    if (dt2) dt2.innerHTML = '<option value="">-- Opsional: Pilih Tanggal ke-2 --</option>';
    ['cs-shift-from', 'cs-shift-to', 'cs-shift-from-2', 'cs-shift-to-2'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    ['cs-p1-badge', 'cs-p2-badge'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.innerHTML = ''; el.classList.add('hidden'); }
    });
    const lbl1 = document.getElementById('lbl-sig-p1-name');
    const lbl2 = document.getElementById('lbl-sig-p2-name');
    if (lbl1) lbl1.innerText = '(Pilih Pemohon)';
    if (lbl2) lbl2.innerText = '(Pilih Pengganti)';
    const reasonEl = document.getElementById('cs-reason');
    if (reasonEl) reasonEl.value = 'Tukar jadwal MOD';

    this.openModal('modal-change-schedule');

    // Silent fresh check so detected dates are always up-to-date
    const sheetName = `${this.matrixMonth} ${this.matrixYear}`;
    fetch(`/api/schedule/current?sheet=${encodeURIComponent(sheetName)}`)
      .then(r => r.json())
      .then(fresh => {
        if (fresh && Array.isArray(fresh.officers) && fresh.officers.length > 0) {
          this.cachedMatrix = fresh;
          const modalOpen = !document.getElementById('modal-change-schedule')?.classList.contains('hidden');
          const appVal = document.getElementById('cs-applicant')?.value;
          const targetVal = document.getElementById('cs-target')?.value;
          if (modalOpen && !appVal && !targetVal) {
            this.refreshOfficerDropdowns(false);
          }
        }
      })
      .catch(() => {});

    setTimeout(() => {
      ['p1', 'p2', 'hrm', 'gm'].forEach(k => {
        const c = document.getElementById(`sig-canvas-${k}`);
        if (c) this.resizeCanvas(c);
        this.clearSig(k);
      });
      this.updateValidationState();
    }, 100);
  },

  initSignaturePads() {
    this.sigPads = {};
    ['p1', 'p2', 'hrm', 'gm'].forEach(key => {
      const canvas = document.getElementById(`sig-canvas-${key}`);
      if (!canvas) return;

      const ctx = canvas.getContext('2d');
      this.resizeCanvas(canvas);

      const pad = {
        key,
        canvas,
        ctx,
        isDrawing: false,
        strokes: 0,
        hasDrawn: false
      };
      this.sigPads[key] = pad;

      const getPos = (e) => {
        const rect = canvas.getBoundingClientRect();
        const clientX = (e.touches && e.touches.length > 0) ? e.touches[0].clientX : e.clientX;
        const clientY = (e.touches && e.touches.length > 0) ? e.touches[0].clientY : e.clientY;
        return {
          x: clientX - rect.left,
          y: clientY - rect.top
        };
      };

      const startDraw = (e) => {
        const app = document.getElementById('cs-applicant')?.value.trim();
        const dateFrom = document.getElementById('cs-date-from')?.value.trim();
        const target = document.getElementById('cs-target')?.value.trim();
        const dateTo = document.getElementById('cs-date-to')?.value.trim();

        if (!app || !dateFrom || !target || !dateTo) {
          e.preventDefault();
          this.showToast('⚠️ Silakan lengkapi data Pihak 1 dan Pihak 2 terlebih dahulu!', 'error');
          return;
        }

        e.preventDefault();
        pad.isDrawing = true;
        const pos = getPos(e);
        ctx.beginPath();
        ctx.moveTo(pos.x, pos.y);
        ctx.strokeStyle = '#38bdf8'; // Glowing cyan signature stroke
        ctx.lineWidth = 2.8;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        document.getElementById(`hint-sig-${key}`)?.classList.add('hidden');
      };

      const draw = (e) => {
        if (!pad.isDrawing) return;
        e.preventDefault();
        const pos = getPos(e);
        ctx.lineTo(pos.x, pos.y);
        ctx.stroke();
        pad.strokes++;
      };

      const endDraw = (e) => {
        if (!pad.isDrawing) return;
        pad.isDrawing = false;
        ctx.closePath();
        if (pad.strokes > 3) {
          pad.hasDrawn = true;
          this.updateSignatureStatus(key, true);
        }
        this.updateValidationState();
      };

      // Mouse
      canvas.addEventListener('mousedown', startDraw);
      canvas.addEventListener('mousemove', draw);
      canvas.addEventListener('mouseup', endDraw);
      canvas.addEventListener('mouseleave', endDraw);

      // Touch
      canvas.addEventListener('touchstart', startDraw, { passive: false });
      canvas.addEventListener('touchmove', draw, { passive: false });
      canvas.addEventListener('touchend', endDraw, { passive: false });
    });
  },

  resizeCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = rect.width > 0 ? rect.width : 320;
    const h = rect.height > 0 ? rect.height : 105;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext('2d');
    if (ctx.resetTransform) {
      ctx.resetTransform();
    } else {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    ctx.scale(dpr, dpr);
  },

  clearSig(key) {
    if (!this.sigPads) return;
    const pad = this.sigPads[key];
    if (!pad) return;
    pad.ctx.clearRect(0, 0, pad.canvas.width, pad.canvas.height);
    pad.strokes = 0;
    pad.hasDrawn = false;
    document.getElementById(`hint-sig-${key}`)?.classList.remove('hidden');
    this.updateSignatureStatus(key, false);
    this.updateValidationState();
  },

  updateSignatureStatus(key, isSigned) {
    const card = document.getElementById(`card-sig-${key}`);
    const statusEl = document.getElementById(`status-sig-${key}`);
    if (isSigned) {
      card?.classList.add('signed');
      if (statusEl) {
        statusEl.className = 'sig-status verified';
        statusEl.innerHTML = '✅ Terverifikasi (Digital Signature)';
      }
    } else {
      card?.classList.remove('signed');
      if (statusEl) {
        statusEl.className = 'sig-status waiting';
        statusEl.innerHTML = '❌ Belum Ditandatangani';
      }
    }
  },

  updateValidationState() {
    let signedCount = 0;
    if (this.sigPads) {
      ['p1', 'p2', 'hrm', 'gm'].forEach(k => {
        if (this.sigPads[k] && this.sigPads[k].hasDrawn) signedCount++;
      });
    }

    const badge = document.getElementById('sig-counter-badge');
    if (badge) {
      badge.innerText = `${signedCount} / 4 Tanda Tangan`;
      if (signedCount === 4) {
        badge.className = 'sig-counter-badge complete';
        badge.innerText = '✅ 4 / 4 Tanda Tangan Lengkap';
      } else {
        badge.className = 'sig-counter-badge';
      }
    }

    const app = document.getElementById('cs-applicant')?.value.trim();
    const dateFrom = document.getElementById('cs-date-from')?.value.trim();
    const target = document.getElementById('cs-target')?.value.trim();
    const dateTo = document.getElementById('cs-date-to')?.value.trim();
    const btnSubmit = document.getElementById('btn-submit-change-schedule');

    const isPihakComplete = Boolean(app) && Boolean(dateFrom) && Boolean(target) && Boolean(dateTo);
    const sigSection = document.getElementById('cs-sig-section');
    const sigBanner = document.getElementById('sig-lock-banner');

    if (sigSection) {
      if (isPihakComplete) {
        sigSection.classList.remove('sig-locked');
        if (sigBanner) {
          sigBanner.className = 'sig-lock-banner unlocked';
          sigBanner.innerHTML = '🔓 Data Pihak 1 & 2 Lengkap. Silakan bubuhkan 4 Tanda Tangan Digital di bawah.';
        }
      } else {
        sigSection.classList.add('sig-locked');
        if (sigBanner) {
          sigBanner.className = 'sig-lock-banner';
          sigBanner.innerHTML = '🔒 Lengkapi data Pihak 1 & Pihak 2 terlebih dahulu untuk membuka lembar tanda tangan';
        }
      }
    }

    const isValid = isPihakComplete && (signedCount === 4);

    if (btnSubmit) {
      if (isValid) {
        btnSubmit.disabled = false;
        btnSubmit.innerText = '🚀 Terapkan & Kirim ke WA Group';
      } else {
        btnSubmit.disabled = true;
        if (!isPihakComplete) {
          btnSubmit.innerText = '⚠️ Lengkapi Data Pihak 1 & Pihak 2';
        } else if (signedCount < 4) {
          btnSubmit.innerText = `🔒 Lengkapi ${4 - signedCount} Tanda Tangan Lagi`;
        } else {
          btnSubmit.innerText = '⚠️ Pilih Tanggal Shift';
        }
      }
    }
  },

  populateDateSelectForSide(side, officerName) {
    const isP1 = side === 'p1';
    const dateSelect = document.getElementById(isP1 ? 'cs-date-from' : 'cs-date-to');
    const hintEl = document.getElementById(isP1 ? 'cs-date-from-hint' : 'cs-date-to-hint');
    const shiftEl = document.getElementById(isP1 ? 'cs-shift-from' : 'cs-shift-to');
    if (!dateSelect) return;

    if (!officerName) {
      dateSelect.innerHTML = isP1
        ? '<option value="">-- Pilih Nama Petugas Dahulu --</option>'
        : '<option value="">-- Pilih Nama Pengganti Dahulu --</option>';
      dateSelect.disabled = true;
      dateSelect.classList.remove('cs-select-auto-locked');
      if (shiftEl) shiftEl.value = '';
      if (hintEl) { hintEl.innerText = ''; hintEl.classList.add('hidden'); hintEl.classList.remove('hint-warn'); }
      return;
    }

    const detectedDates = this.getDetectedDatesForOfficer(officerName);
    const availableShifts = this.getUpcomingShiftsForOfficer(officerName);
    const period = this.getActiveSchedulePeriod();

    if (detectedDates.length === 0 || availableShifts.length === 0) {
      const msg = period.isPastMonth
        ? 'Periode bulan ini sudah berlalu'
        : 'Tidak ada jadwal MOD tersisa di bulan ini';
      dateSelect.innerHTML = `<option value="">-- ${msg} --</option>`;
      dateSelect.disabled = true;
      dateSelect.classList.remove('cs-select-auto-locked');
      if (shiftEl) shiftEl.value = '';
      if (hintEl) {
        hintEl.innerText = `⚠️ ${msg}`;
        hintEl.classList.remove('hidden');
        hintEl.classList.add('hint-warn');
      }
      return;
    }

    if (detectedDates.length === 1 && availableShifts.length === 1) {
      const only = availableShifts[0];
      dateSelect.innerHTML = `<option value="${only.dateStr}" data-shift="${only.shift}" selected>${this.escapeHtmlCs(only.label)}</option>`;
      dateSelect.value = only.dateStr;
      dateSelect.disabled = true;
      dateSelect.classList.add('cs-select-auto-locked');
      if (shiftEl) shiftEl.value = only.shift;
      if (hintEl) {
        hintEl.innerText = '✅ Otomatis terdeteksi & dikunci sesuai jadwal MOD resmi.';
        hintEl.classList.remove('hidden', 'hint-warn');
      }
      return;
    }

    if (detectedDates.length === 1 && availableShifts.length > 1) {
      dateSelect.innerHTML = availableShifts.map((s, idx) =>
        `<option value="${s.dateStr}" data-shift="${s.shift}"${idx === 0 ? ' selected' : ''}>${this.escapeHtmlCs(s.label)}</option>`
      ).join('');
      dateSelect.selectedIndex = 0;
      dateSelect.disabled = false;
      dateSelect.classList.add('cs-select-auto-locked');
      if (shiftEl) shiftEl.value = availableShifts[0].shift;
      if (hintEl) {
        hintEl.innerText = '✅ Tanggal MOD 1 & 2 terdeteksi otomatis (bisa pilih Full Day atau Hanya MOD 1 / MOD 2).';
        hintEl.classList.remove('hidden', 'hint-warn');
      }
      return;
    }

    dateSelect.innerHTML = `<option value="">-- Pilih dari ${detectedDates.length} Jadwal MOD Terdeteksi --</option>` + availableShifts.map(s =>
      `<option value="${s.dateStr}" data-shift="${s.shift}">${this.escapeHtmlCs(s.label)}</option>`
    ).join('');
    dateSelect.disabled = false;
    dateSelect.classList.remove('cs-select-auto-locked');
    if (shiftEl) shiftEl.value = '';
    if (hintEl) {
      hintEl.innerText = `📅 Menampilkan ${detectedDates.length} tanggal MOD resmi milik ${officerName}.`;
      hintEl.classList.remove('hidden', 'hint-warn');
    }
  },

  onApplicantChange() {
    this.refreshOfficerDropdowns(true);
    const appName = document.getElementById('cs-applicant')?.value.trim();
    const lbl = document.getElementById('lbl-sig-p1-name');
    if (lbl) lbl.innerText = appName || '(Pilih Pemohon)';

    this.populateDateSelectForSide('p1', appName);
    this.updateOfficerBadge('p1');
    this.onDateFromChange();
  },

  isFullDoubleShift(s) {
    return /^MOD\s*1\s*[&\/+]\s*2$/i.test(String(s || '').replace(/\s+/g, ' ').trim());
  },

  syncSecondDateSelectors() {
    const appName = document.getElementById('cs-applicant')?.value.trim();
    const targetName = document.getElementById('cs-target')?.value.trim();
    const dfEl = document.getElementById('cs-date-from');
    const dfOpt = dfEl ? dfEl.options[dfEl.selectedIndex] : null;
    const dateFrom = dfEl?.value || '';
    const shiftFrom = dfOpt?.getAttribute('data-shift') || '';

    const dtEl = document.getElementById('cs-date-to');
    const dtOpt = dtEl ? dtEl.options[dtEl.selectedIndex] : null;
    const dateTo = dtEl?.value || '';
    const shiftTo = dtOpt?.getAttribute('data-shift') || '';

    const p1IsFull = Boolean(dateFrom) && this.isFullDoubleShift(shiftFrom);
    const p2IsFull = Boolean(dateTo) && this.isFullDoubleShift(shiftTo);

    const dt2Wrap = document.getElementById('cs-date-to-2-wrap');
    const dt2El = document.getElementById('cs-date-to-2');
    const dt2Hint = document.getElementById('cs-date-to-2-hint');
    const st2El = document.getElementById('cs-shift-to-2');
    if (dt2Wrap && dt2El) {
      if (p1IsFull && dateTo && !p2IsFull && targetName) {
        const prevVal = dt2El.value;
        const allP2 = this.getUpcomingShiftsForOfficer(targetName).filter(s => s.dateStr !== dateTo && !this.isFullDoubleShift(s.shift));
        if (allP2.length > 0) {
          dt2El.innerHTML = '<option value="">-- Tidak pakai tanggal ke-2 (1 shift saja) --</option>' + allP2.map(s =>
            `<option value="${s.dateStr}" data-shift="${s.shift}">${this.escapeHtmlCs(s.label)}</option>`
          ).join('');
          if (prevVal && allP2.some(s => s.dateStr === prevVal)) {
            dt2El.value = prevVal;
          } else if (allP2.length === 1) {
            dt2El.value = allP2[0].dateStr;
          }
          const selOpt = dt2El.options[dt2El.selectedIndex];
          if (st2El) st2El.value = selOpt?.getAttribute('data-shift') || '';
          if (dt2Hint) {
            dt2Hint.innerText = allP2.length === 1
              ? '✅ Tanggal MOD ke-2 terdeteksi otomatis agar seimbang (2 Shift ⇄ 2 Shift).'
              : `📅 Pilih 1 lagi dari ${allP2.length} tanggal MOD resmi tersisa agar seimbang.`;
            dt2Hint.classList.remove('hidden', 'hint-warn');
          }
          dt2Wrap.classList.remove('hidden');
        } else {
          dt2El.value = '';
          if (st2El) st2El.value = '';
          if (dt2Hint) dt2Hint.classList.add('hidden');
          dt2Wrap.classList.add('hidden');
        }
      } else {
        dt2El.value = '';
        if (st2El) st2El.value = '';
        if (dt2Hint) dt2Hint.classList.add('hidden');
        dt2Wrap.classList.add('hidden');
      }
    }

    const df2Wrap = document.getElementById('cs-date-from-2-wrap');
    const df2El = document.getElementById('cs-date-from-2');
    const df2Hint = document.getElementById('cs-date-from-2-hint');
    const sf2El = document.getElementById('cs-shift-from-2');
    if (df2Wrap && df2El) {
      if (p2IsFull && dateFrom && !p1IsFull && appName) {
        const prevVal = df2El.value;
        const allP1 = this.getUpcomingShiftsForOfficer(appName).filter(s => s.dateStr !== dateFrom && !this.isFullDoubleShift(s.shift));
        if (allP1.length > 0) {
          df2El.innerHTML = '<option value="">-- Tidak pakai tanggal ke-2 (1 shift saja) --</option>' + allP1.map(s =>
            `<option value="${s.dateStr}" data-shift="${s.shift}">${this.escapeHtmlCs(s.label)}</option>`
          ).join('');
          if (prevVal && allP1.some(s => s.dateStr === prevVal)) {
            df2El.value = prevVal;
          } else if (allP1.length === 1) {
            df2El.value = allP1[0].dateStr;
          }
          const selOpt = df2El.options[df2El.selectedIndex];
          if (sf2El) sf2El.value = selOpt?.getAttribute('data-shift') || '';
          if (df2Hint) {
            df2Hint.innerText = allP1.length === 1
              ? '✅ Tanggal MOD ke-2 terdeteksi otomatis agar seimbang (2 Shift ⇄ 2 Shift).'
              : `📅 Pilih 1 lagi dari ${allP1.length} tanggal MOD resmi tersisa agar seimbang.`;
            df2Hint.classList.remove('hidden', 'hint-warn');
          }
          df2Wrap.classList.remove('hidden');
        } else {
          df2El.value = '';
          if (sf2El) sf2El.value = '';
          if (df2Hint) df2Hint.classList.add('hidden');
          df2Wrap.classList.add('hidden');
        }
      } else {
        df2El.value = '';
        if (sf2El) sf2El.value = '';
        if (df2Hint) df2Hint.classList.add('hidden');
        df2Wrap.classList.add('hidden');
      }
    }
  },

  onDateFrom2Change() {
    const el = document.getElementById('cs-date-from-2');
    const opt = el ? el.options[el.selectedIndex] : null;
    const shiftEl = document.getElementById('cs-shift-from-2');
    if (shiftEl) shiftEl.value = opt?.getAttribute('data-shift') || '';
    this.updateValidationState();
  },

  onDateTo2Change() {
    const el = document.getElementById('cs-date-to-2');
    const opt = el ? el.options[el.selectedIndex] : null;
    const shiftEl = document.getElementById('cs-shift-to-2');
    if (shiftEl) shiftEl.value = opt?.getAttribute('data-shift') || '';
    this.updateValidationState();
  },

  onDateFromChange() {
    const dateSelect = document.getElementById('cs-date-from');
    const selectedOpt = dateSelect?.options[dateSelect.selectedIndex];
    const shiftKey = selectedOpt?.getAttribute('data-shift') || '';
    const shiftSelect = document.getElementById('cs-shift-from');
    if (shiftSelect) shiftSelect.value = shiftKey;
    this.syncSecondDateSelectors();
    this.updateValidationState();
  },

  onTargetChange() {
    this.refreshOfficerDropdowns(true);
    const targetName = document.getElementById('cs-target')?.value.trim();
    const lbl = document.getElementById('lbl-sig-p2-name');
    if (lbl) lbl.innerText = targetName || '(Pilih Pengganti)';

    this.populateDateSelectForSide('p2', targetName);
    this.updateOfficerBadge('p2');
    this.onDateToChange();
  },

  onDateToChange() {
    const dateSelect = document.getElementById('cs-date-to');
    const selectedOpt = dateSelect?.options[dateSelect.selectedIndex];
    const shiftKey = selectedOpt?.getAttribute('data-shift') || '';
    const shiftSelect = document.getElementById('cs-shift-to');
    if (shiftSelect) shiftSelect.value = shiftKey;
    this.syncSecondDateSelectors();
    this.updateValidationState();
  },

  getUpcomingShiftsForOfficer(officerName) {
    const results = [];
    const detected = this.getDetectedDatesForOfficer(officerName);
    if (detected.length === 0) return results;

    const period = this.getActiveSchedulePeriod();

    detected.forEach(item => {
      if (item.isFullDouble) {
        results.push({
          day: item.day,
          dateStr: item.dateStr,
          shift: 'MOD 1 & 2',
          label: `Tgl ${item.day} ${period.monthId} (${item.dayStr}) - MOD 1 & 2 (Full Day / 2 Shift)`
        });
        results.push({
          day: item.day,
          dateStr: item.dateStr,
          shift: 'MOD1',
          label: `Tgl ${item.day} ${period.monthId} (${item.dayStr}) - Hanya MOD 1 Pagi [dari MOD 1&2]`
        });
        results.push({
          day: item.day,
          dateStr: item.dateStr,
          shift: 'MOD2',
          label: `Tgl ${item.day} ${period.monthId} (${item.dayStr}) - Hanya MOD 2 Sore [dari MOD 1&2]`
        });
      } else {
        results.push({
          day: item.day,
          dateStr: item.dateStr,
          shift: item.shift,
          label: `Tgl ${item.day} ${period.monthId} (${item.dayStr}) - Shift ${item.shift}`
        });
      }
    });
    return results;
  },

  formatIndonesianDateStr(dateStr) {
    if (!dateStr) return '-';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    const dObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    const dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    return `${dayNames[dObj.getDay()]}, ${dObj.getDate()} ${monthNames[dObj.getMonth()]} ${dObj.getFullYear()}`;
  },

  buildChangeScheduleMessage() {
    const applicant = document.getElementById('cs-applicant')?.value.trim() || '(Nama Pemohon)';
    const dateFromEl = document.getElementById('cs-date-from');
    const dateFromOpt = dateFromEl ? dateFromEl.options[dateFromEl.selectedIndex] : null;
    const dateFrom = dateFromEl?.value || '';
    const shiftFrom = dateFromOpt?.getAttribute('data-shift') || document.getElementById('cs-shift-from')?.value || 'MOD';

    const target = document.getElementById('cs-target')?.value.trim() || '(Nama Pengganti)';
    const dateToEl = document.getElementById('cs-date-to');
    const dateToOpt = dateToEl ? dateToEl.options[dateToEl.selectedIndex] : null;
    const dateTo = dateToEl?.value || '';
    const shiftTo = dateToOpt?.getAttribute('data-shift') || document.getElementById('cs-shift-to')?.value || 'MOD';

    const reason = document.getElementById('cs-reason')?.value.trim() || 'Tukar jadwal MOD';

    const shiftLabels = {
      'MOD1': 'MOD 1 (Pagi 09:00 - 17:00 WIB)',
      'MOD2': 'MOD 2 (Sore 16:00 - 23:00 WIB)',
      'MOD 1 & 2': 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)',
      'MOD 1&2': 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)',
      'MOD1&2': 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)',
      'MOD': 'MOD (Sore 18:00 - 23:00 WIB)'
    };

    const portalUrl = 'https://mod.appsbee.my.id/jadwal';

    const dateFrom2El = document.getElementById('cs-date-from-2');
    const dateFrom2Opt = dateFrom2El ? dateFrom2El.options[dateFrom2El.selectedIndex] : null;
    const dateFrom2 = dateFrom2El?.value || '';
    const shiftFrom2 = dateFrom2Opt?.getAttribute('data-shift') || '';

    const dateTo2El = document.getElementById('cs-date-to-2');
    const dateTo2Opt = dateTo2El ? dateTo2El.options[dateTo2El.selectedIndex] : null;
    const dateTo2 = dateTo2El?.value || '';
    const shiftTo2 = dateTo2Opt?.getAttribute('data-shift') || '';

    let msg = `🏨 *FORM PERUBAHAN JADWAL MOD (CHANGE SCHEDULE)*\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `📌 *DETAIL PERUBAHAN JADWAL:*\n`;
    msg += `👤 *1. Petugas Pemohon:* ${applicant}\n`;
    if (dateFrom2) {
      msg += `📅 *Jadwal Asal 1:* ${this.formatIndonesianDateStr(dateFrom)} — ${shiftLabels[shiftFrom] || shiftFrom}\n`;
      msg += `📅 *Jadwal Asal 2:* ${this.formatIndonesianDateStr(dateFrom2)} — ${shiftLabels[shiftFrom2] || shiftFrom2}\n\n`;
    } else {
      msg += `📅 *Jadwal Asal:* ${this.formatIndonesianDateStr(dateFrom)}\n`;
      msg += `⏰ *Shift Asal:* ${shiftLabels[shiftFrom] || shiftFrom}\n\n`;
    }

    msg += `🔄 *2. Petugas Pengganti:* ${target}\n`;
    if (dateTo2) {
      msg += `📅 *Jadwal Pengganti 1:* ${this.formatIndonesianDateStr(dateTo)} — ${shiftLabels[shiftTo] || shiftTo}\n`;
      msg += `📅 *Jadwal Pengganti 2:* ${this.formatIndonesianDateStr(dateTo2)} — ${shiftLabels[shiftTo2] || shiftTo2}\n\n`;
    } else {
      msg += `📅 *Jadwal Pengganti:* ${this.formatIndonesianDateStr(dateTo)}\n`;
      msg += `⏰ *Shift Pengganti:* ${shiftLabels[shiftTo] || shiftTo}\n\n`;
    }

    msg += `📝 *Alasan Perubahan:* ${reason}\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    msg += `🔗 *Portal Jadwal:* ${portalUrl}`;

    return msg;
  },

  copyChangeScheduleText() {
    const msg = this.buildChangeScheduleMessage();
    navigator.clipboard.writeText(msg).then(() => {
      this.showToast('📋 Format pengajuan perubahan jadwal disalin!', 'success');
    }).catch(() => {
      this.showToast('📋 Format pengajuan berhasil disalin!', 'success');
    });
  },

  async submitPaperlessChangeSchedule() {
    const applicant = document.getElementById('cs-applicant')?.value.trim();
    const dateFromEl = document.getElementById('cs-date-from');
    const dateFromOpt = dateFromEl ? dateFromEl.options[dateFromEl.selectedIndex] : null;
    const dateFrom = dateFromEl?.value;
    const shiftFrom = dateFromOpt?.getAttribute('data-shift') || document.getElementById('cs-shift-from')?.value || 'MOD';

    const target = document.getElementById('cs-target')?.value.trim();
    const dateToEl = document.getElementById('cs-date-to');
    const dateToOpt = dateToEl ? dateToEl.options[dateToEl.selectedIndex] : null;
    const dateTo = dateToEl?.value;
    const shiftTo = dateToOpt?.getAttribute('data-shift') || document.getElementById('cs-shift-to')?.value || 'MOD';

    const reason = document.getElementById('cs-reason')?.value.trim() || 'Tukar jadwal MOD';

    const signatures = {};
    for (const key of ['p1', 'p2', 'gm', 'hrm']) {
      const pad = this.sigPads ? this.sigPads[key] : null;
      if (!pad || !pad.hasDrawn) {
        this.showToast(`Tanda tangan ${key.toUpperCase()} belum lengkap!`, 'error');
        return;
      }
      signatures[key] = pad.canvas.toDataURL('image/png');
    }

    if (!applicant || !target || !dateFrom) {
      this.showToast('Silakan pilih nama pemohon, pengganti, dan tanggal shift!', 'error');
      return;
    }

    const btnSubmit = document.getElementById('btn-submit-change-schedule');
    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.innerText = '⏳ Menyimpan & Mengirim ke WA Group...';
    }

    try {
      const waMessage = this.buildChangeScheduleMessage();
      const dateFrom2El = document.getElementById('cs-date-from-2');
      const dateFrom2Opt = dateFrom2El ? dateFrom2El.options[dateFrom2El.selectedIndex] : null;
      const dateFrom2 = dateFrom2El?.value || null;
      const shiftFrom2 = dateFrom2 ? (dateFrom2Opt?.getAttribute('data-shift') || 'MOD') : null;

      const dateTo2El = document.getElementById('cs-date-to-2');
      const dateTo2Opt = dateTo2El ? dateTo2El.options[dateTo2El.selectedIndex] : null;
      const dateTo2 = dateTo2El?.value || null;
      const shiftTo2 = dateTo2 ? (dateTo2Opt?.getAttribute('data-shift') || 'MOD') : null;

      const payload = {
        sheetName: (this.cachedMatrix && this.cachedMatrix.sheetName) ? this.cachedMatrix.sheetName : `${this.matrixMonth} ${this.matrixYear}`,
        applicant,
        applicantDate: dateFrom,
        applicantShift: shiftFrom,
        applicantDate2: dateFrom2,
        applicantShift2: shiftFrom2,
        target,
        targetDate: dateTo || dateFrom,
        targetShift: shiftTo,
        targetDate2: dateTo2,
        targetShift2: shiftTo2,
        reason,
        signatures,
        waMessage
      };

      const res = await fetch('/api/schedule/change-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (data.success) {
        this.showToast('🎉 Perubahan jadwal berhasil disetujui 4 Pihak & otomatis terkirim ke WhatsApp Group!', 'success');
        this.closeModal('modal-change-schedule');
        if (data.schedule && Array.isArray(data.schedule.officers)) {
          this.cachedMatrix = data.schedule;
          this.renderMatrixTable(data.schedule);
        } else {
          await this.loadMatrixData(this.matrixMonth, this.matrixYear, false);
        }
        await this.loadDutyData();
        await this.loadScheduleSwaps();
      } else {
        this.showToast(data.error || 'Gagal menerapkan perubahan jadwal.', 'error');
      }
    } catch (e) {
      console.error('Submit change request error:', e);
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
      }
    }
  },

  openSendModal(shiftKey) {
    this.pendingModalShift = shiftKey;
    const titles = {
      'MOD1': 'Kirim Notifikasi Shift Pagi (MOD 1 - 09:00 - 17:00 WIB)',
      'MOD2': 'Kirim Notifikasi Shift Sore (MOD 2 - 16:00 - 23:00 WIB)',
      'MOD12': 'Kirim Notifikasi Full Day (MOD 1 & 2 - 09:00 - 23:00 WIB)',
      'MOD': 'Kirim Notifikasi Shift Sore (MOD - 18:00 - 23:00 WIB / Weekday)',
      'ALL': 'Kirim Ringkasan Semua Shift Hari Ini'
    };
    const modalTitle = document.getElementById('modal-send-title');
    if (modalTitle) {
      modalTitle.innerText = titles[shiftKey] || 'Konfirmasi Pengiriman';
    }
    
    const modalTarget = document.getElementById('modal-send-target');
    if (modalTarget) {
      modalTarget.innerText = this.config?.waGateway?.targetNumber || 'Belum diatur';
    }

    const dateStr = this.formatDateWIB();
    fetch('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shift: shiftKey, date: dateStr })
    }).then(r => r.json()).then(d => {
      const modalText = document.getElementById('modal-preview-text');
      if (modalText) modalText.innerText = d.message;
      this.openModal('modal-send');
    });
  },

  async executeSendShift(shiftKey) {
    const btn = document.getElementById('btn-modal-confirm-send');
    if (btn) {
      btn.innerHTML = '⏳ Mengirim...';
      btn.disabled = true;
    }

    try {
      const dateStr = this.formatDateWIB();
      const res = await fetch('/api/send/shift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shift: shiftKey, date: dateStr })
      });
      const data = await res.json();
      this.closeModal();

      if (data.success) {
        this.showToast('✅ Pesan berhasil dikirim ke WhatsApp Group!', 'success');
      } else if (data.skipped) {
        this.showToast(`ℹ️ ${data.reason || 'Pengiriman dilewati: Tidak ada petugas yang dijadwalkan.'}`, 'warning');
      } else {
        this.showToast(`❌ Gagal kirim: ${data.error || data.reason || 'Periksa gateway WA'}`, 'error');
      }
      await this.loadLogs();
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.innerHTML = 'Kirim Sekarang 🚀';
        btn.disabled = false;
      }
    }
  },

  async sendCustomBroadcast() {
    const text = document.getElementById('custom-broadcast-text')?.value || '';
    if (!text.trim()) {
      this.showToast('Isi pesan tidak boleh kosong!', 'error');
      return;
    }

    const btn = document.getElementById('btn-submit-broadcast');
    if (btn) {
      btn.innerHTML = '⏳ Mengirim...';
      btn.disabled = true;
    }

    try {
      const res = await fetch('/api/send/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('✅ Pesan pengumuman berhasil dikirim!', 'success');
        document.getElementById('custom-broadcast-text').value = '';
      } else {
        this.showToast(`❌ Gagal: ${data.error || 'Respon error dari gateway'}`, 'error');
      }
      await this.loadLogs();
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.innerHTML = '<span class="btn-icon">📨</span> Kirim Pesan Bebas Sekarang';
        btn.disabled = false;
      }
    }
  },

  async loadLogs() {
    try {
      const res = await fetch('/api/logs?limit=50');
      const data = await res.json();
      const logs = data.logs || [];
      const logCountEl = document.getElementById('logs-count');
      if (logCountEl) logCountEl.innerText = logs.length;
      
      const tbody = document.getElementById('logs-tbody');
      if (!tbody) return;

      if (logs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="text-center py-4">Belum ada riwayat pengiriman.</td></tr>`;
        return;
      }

      tbody.innerHTML = logs.map(l => {
        const time = new Date(l.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
        const isOk = l.status === 'SUCCESS';
        const badgeClass = isOk ? 'status-badge-success' : 'status-badge-failed';
        const msgSnippet = (l.messageText || l.message || '').substring(0, 45) + '...';

        return `
          <tr>
            <td>${time}</td>
            <td><span class="badge">${l.type || 'AUTO'}</span></td>
            <td><strong>${l.shift || 'N/A'}</strong></td>
            <td><span class="${badgeClass}">${l.status}</span></td>
            <td><code>${l.target || '-'}</code></td>
            <td title="${(l.messageText || '').replace(/"/g, '&quot;')}">${msgSnippet}</td>
          </tr>
        `;
      }).join('');
    } catch (e) {
      console.error('Failed to load logs:', e);
    }
  },

  
  // ==========================================
  // SCHEDULE CHANGE REPORT (HRD.18-Rev.00)
  // ==========================================
  cachedSwaps: [],

  async loadScheduleSwaps(syncRemote = false) {
    try {
      // If already cached, render immediately for instant responsiveness
      if (this.cachedSwaps && this.cachedSwaps.length > 0) {
        this.renderScheduleSwapsTable(this.cachedSwaps);
      }

      const syncParam = syncRemote ? '&sync=true' : '';
      const res = await fetch(`/api/schedule/swaps?_t=${Date.now()}${syncParam}`, { credentials: 'same-origin' });
      if (res.status === 401) {
        this.showLoginOverlay();
        this.showToast('⚠️ Sesi login diperlukan untuk melihat Laporan Tukar Jadwal.', 'error');
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const swaps = await res.json();
      if (!Array.isArray(swaps)) {
        throw new Error(swaps?.error || 'Format data laporan tidak valid');
      }
      this.cachedSwaps = swaps;
      
      const badge = document.getElementById('swaps-count');
      if (badge) badge.innerText = this.cachedSwaps.length;

      this.renderScheduleSwapsTable(this.cachedSwaps);
      if (syncRemote && this.cachedSwaps.length > 0) {
        this.showToast(`✅ Tersinkronisasi ${this.cachedSwaps.length} laporan tukar jadwal.`, 'success');
      }
    } catch (err) {
      console.error('Failed to load schedule swaps:', err);
      const tbody = document.getElementById('swaps-tbody');
      if (tbody && (!this.cachedSwaps || this.cachedSwaps.length === 0)) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center py-4 text-danger">Gagal memuat data laporan tukar jadwal. Coba klik Segarkan & Sinkron.</td></tr>';
      }
    }
  },

  renderScheduleSwapsTable(swaps) {
    const tbody = document.getElementById('swaps-tbody');
    if (!tbody) return;

    if (!swaps || swaps.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center py-4">Belum ada permohonan penukaran jadwal.</td></tr>';
      return;
    }

    const shiftLabels = { 'MOD1': 'MOD 1', 'MOD2': 'MOD 2', 'MOD 1 & 2': 'MOD 1&2', 'MOD 1&2': 'MOD 1&2', 'MOD1&2': 'MOD 1&2', 'MOD': 'MOD' };
    const officers = this.masterOfficers || [];

    tbody.innerHTML = swaps.map((s, idx) => {
      const p1Off = officers.find(o => (o.name || '').toLowerCase() === (s.applicant || '').toLowerCase());
      const p2Off = officers.find(o => (o.name || '').toLowerCase() === (s.target || '').toLowerCase());

      const p1Role = p1Off ? (p1Off.role || p1Off.level) : 'Petugas MOD';
      const p2Role = p2Off ? (p2Off.role || p2Off.level) : 'Petugas MOD';
      const p1Dept = p1Off?.department || this.getDepartmentFromRole(p1Role);
      const p2Dept = p2Off?.department || this.getDepartmentFromRole(p2Role);

      const dateObj = new Date(s.timestamp || Date.now());
      const dateFormatted = !isNaN(dateObj.getTime())
        ? dateObj.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
        : '-';
      const timeFormatted = !isNaN(dateObj.getTime())
        ? dateObj.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
        : '-';

      const shiftFromBase = `${shiftLabels[s.applicantShift] || s.applicantShift || 'MOD'} (Tgl ${s.applicantDay || '-'})`;
      const shiftFromText = s.applicantDay2
        ? `${shiftFromBase} + ${shiftLabels[s.applicantShift2] || s.applicantShift2 || 'MOD'} (Tgl ${s.applicantDay2})`
        : shiftFromBase;
      const shiftToBase = `${shiftLabels[s.targetShift] || s.targetShift || 'MOD'} (Tgl ${s.targetDay || '-'})`;
      const shiftToText = s.targetDay2
        ? `${shiftToBase} + ${shiftLabels[s.targetShift2] || s.targetShift2 || 'MOD'} (Tgl ${s.targetDay2})`
        : shiftToBase;

      return `
        <tr onclick="app.showScheduleChangeReport('${s.id}')" class="clickable-swap-row" title="Klik baris ini untuk membuka Dokumen Resmi SCHEDULE CHANGE MOD">
          <td style="text-align: center;">${idx + 1}</td>
          <td>
            <strong>${dateFormatted}</strong><br>
            <span class="text-muted text-xs">${timeFormatted} WIB</span>
          </td>
          <td>
            <strong>${s.applicant || '-'}</strong><br>
            <span class="text-muted text-xs">${p1Role} &bull; ${p1Dept}</span>
          </td>
          <td>
            <span class="swap-pill-shift">${shiftFromText}</span>
            <span class="swap-arrow-icon">⇄</span>
            <span class="swap-pill-shift">${shiftToText}</span>
          </td>
          <td>
            <strong>${s.target || '-'}</strong><br>
            <span class="text-muted text-xs">${p2Role} &bull; ${p2Dept}</span>
          </td>
          <td style="text-align: center;">
            <span class="badge badge-manager">✅ 4 Pihak Lengkap</span>
          </td>
        </tr>
      `;
    }).join('');
  },

  filterSwaps(query) {
    const q = (query || '').toLowerCase().trim();
    if (!q) {
      this.renderScheduleSwapsTable(this.cachedSwaps);
      return;
    }
    const filtered = (this.cachedSwaps || []).filter(s =>
      (s.applicant || '').toLowerCase().includes(q) ||
      (s.target || '').toLowerCase().includes(q) ||
      (s.reason || '').toLowerCase().includes(q)
    );
    this.renderScheduleSwapsTable(filtered);
  },

  async showScheduleChangeReport(swapId) {
    if (!this.cachedSwaps || this.cachedSwaps.length === 0) {
      await this.loadScheduleSwaps();
    }
    const swap = (this.cachedSwaps || []).find(s => String(s.id) === String(swapId));
    if (!swap) {
      this.showToast('Data laporan tidak ditemukan.', 'error');
      return;
    }

    try {
      const container = document.getElementById('printable-schedule-change-form');
      if (container) {
        container.innerHTML = this.renderDafamScheduleChangeDoc(swap);
      }

      // Use robust openModal to reset display, visibility, and pointer-events
      this.openModal('modal-schedule-change-report');
    } catch (err) {
      console.error('Error opening schedule change report:', err);
      this.showToast(`Gagal membuka laporan: ${err.message}`, 'error');
    }
  },

  closeScheduleChangeReport() {
    this.closeModal('modal-schedule-change-report');
  },

  printScheduleChangeReport() {
    window.print();
  },

  getDepartmentFromRole(role = '') {
    const r = (role || '').toLowerCase();
    if (r.includes('hr') || r.includes('human') || r.includes('personalia')) return 'Human Resources';
    if (r.includes('front office') || r.includes('fo') || r.includes('reception') || r.includes('guest')) return 'Front Office';
    if (r.includes('it') || r.includes('tech') || r.includes('system')) return 'Information Technology';
    if (r.includes('sales') || r.includes('marketing') || r.includes('marcom')) return 'Sales & Marketing';
    if (r.includes('fb') || r.includes('food') || r.includes('beverage') || r.includes('restaurant') || r.includes('kitchen') || r.includes('bar')) return 'Food & Beverage';
    if (r.includes('housekeeping') || r.includes('hk') || r.includes('laundry')) return 'Housekeeping';
    if (r.includes('engineering') || r.includes('maintenance')) return 'Engineering';
    if (r.includes('accounting') || r.includes('finance') || r.includes('purchasing')) return 'Finance & Accounting';
    if (r.includes('security') || r.includes('safety')) return 'Security';
    return 'Operational';
  },

  renderDafamScheduleChangeDoc(swap) {
    if (!swap) return '';

    const officers = this.masterOfficers || [];
    const p1Officer = officers.find(o => (o.name || '').trim().toLowerCase() === (swap.applicant || '').trim().toLowerCase()) || {};
    const p2Officer = officers.find(o => (o.name || '').trim().toLowerCase() === (swap.target || '').trim().toLowerCase()) || {};

    const p1Name = swap.applicant || '-';
    const p2Name = swap.target || '-';

    const p1Dept = p1Officer.department || this.getDepartmentFromRole(p1Officer.role || 'Operational');
    const p2Dept = p2Officer.department || this.getDepartmentFromRole(p2Officer.role || 'Operational');

    const p1Pos = p1Officer.role || 'Petugas MOD';
    const p2Pos = p2Officer.role || 'Petugas MOD';

    const p1IdNo = p1Officer.id ? `EMP-${String(p1Officer.id).padStart(3, '0')}` : '-';
    const p2IdNo = p2Officer.id ? `EMP-${String(p2Officer.id).padStart(3, '0')}` : '-';

    const shiftLabels = {
      'MOD1': 'MOD 1 (Pagi 09:00 - 17:00 WIB)',
      'MOD2': 'MOD 2 (Sore 16:00 - 23:00 WIB)',
      'MOD 1 & 2': 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)',
      'MOD 1&2': 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)',
      'MOD1&2': 'MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)',
      'MOD': 'MOD (Sore 18:00 - 23:00 WIB)'
    };

    const formatDateStr = (dStr) => {
      if (!dStr) return '-';
      if (typeof dStr === 'string' && dStr.includes('-')) {
        const parts = dStr.split('-');
        if (parts.length === 3) {
          const dObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
          const dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
          const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
          return `${dayNames[dObj.getDay()]}, ${dObj.getDate()} ${monthNames[dObj.getMonth()]} ${dObj.getFullYear()}`;
        }
      }
      return dStr;
    };

    const buildCellHtml = (sh1, d1, sh2, d2) => {
      const s1 = shiftLabels[sh1] || sh1 || 'MOD';
      const dt1 = formatDateStr(d1);
      let html = `<strong>${s1}</strong><br><span>${dt1}</span>`;
      if (d2) {
        const s2 = shiftLabels[sh2] || sh2 || 'MOD';
        const dt2 = formatDateStr(d2);
        html += `<div style="margin-top:4px;padding-top:4px;border-top:1px dashed #cbd5e1;"><strong>${s2}</strong><br><span>${dt2}</span></div>`;
      }
      return html;
    };

    const p1FromHtml = buildCellHtml(swap.applicantShift, swap.applicantDate, swap.applicantShift2, swap.applicantDate2);
    const p2FromHtml = buildCellHtml(swap.targetShift, swap.targetDate || swap.applicantDate, swap.targetShift2, swap.targetDate2);
    const p1ToHtml = p2FromHtml;
    const p2ToHtml = p1FromHtml;

    const sigs = swap.signatures || {};

    return `
      <div class="dafam-doc-wrapper">
        <!-- Logo Hotel Dafam Semarang -->
        <div class="dafam-header-area">
          <div class="dafam-logo-brand">
            <span class="dafam-brand-hotel">HOTEL</span>
            <span class="dafam-brand-name">dafam</span>
            <span class="dafam-brand-city">SEMARANG</span>
          </div>
          <h1 class="dafam-main-title">SCHEDULE CHANGE MOD</h1>
        </div>

        <!-- Main Form Table -->
        <table class="dafam-form-table">
          <thead>
            <tr>
              <th class="col-head-blank"></th>
              <th class="col-head-emp">1<sup>ST</sup> EMPLOYEE</th>
              <th class="col-head-emp">2<sup>ND</sup> EMPLOYEE</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="col-label-field">NAME</td>
              <td class="col-value-field">${p1Name}</td>
              <td class="col-value-field">${p2Name}</td>
            </tr>
            <tr>
              <td class="col-label-field">DEPARTMENT/SECTION</td>
              <td class="col-value-field">${p1Dept}</td>
              <td class="col-value-field">${p2Dept}</td>
            </tr>
            <tr>
              <td class="col-label-field">POSITION</td>
              <td class="col-value-field">${p1Pos}</td>
              <td class="col-value-field">${p2Pos}</td>
            </tr>
            <tr>
              <td class="col-label-field">ID No.</td>
              <td class="col-value-field">${p1IdNo}</td>
              <td class="col-value-field">${p2IdNo}</td>
            </tr>
            <tr>
              <td colspan="3" class="col-section-divider">SCHEDULE CHANGE MOD</td>
            </tr>
            <tr>
              <td class="col-label-field">FROM</td>
              <td class="col-value-field">${p1FromHtml}</td>
              <td class="col-value-field">${p2FromHtml}</td>
            </tr>
            <tr>
              <td class="col-label-field">TO</td>
              <td class="col-value-field">${p1ToHtml}</td>
              <td class="col-value-field">${p2ToHtml}</td>
            </tr>
          </tbody>
        </table>

        <!-- Signatures Row (4 Columns - Matching HRD.18-Rev.00 Template) -->
        <div class="dafam-sig-grid">
          <!-- 1. Requested by (Employee 1) -->
          <div class="dafam-sig-box">
            <div class="dafam-sig-header">Requested by</div>
            <div class="dafam-sig-canvas-box">
              ${sigs.p1 ? `<img src="${sigs.p1}" alt="Tanda Tangan Pemohon" class="dafam-sig-render-img">` : '<span class="dafam-no-sig">(Belum ditandatangani)</span>'}
            </div>
            <div class="dafam-sig-underline"></div>
            <div class="dafam-sig-role-label">Employee 1</div>
          </div>

          <!-- 2. Agreed by (Employee 2) -->
          <div class="dafam-sig-box">
            <div class="dafam-sig-header">Agreed by</div>
            <div class="dafam-sig-canvas-box">
              ${sigs.p2 ? `<img src="${sigs.p2}" alt="Tanda Tangan Pengganti" class="dafam-sig-render-img">` : '<span class="dafam-no-sig">(Belum ditandatangani)</span>'}
            </div>
            <div class="dafam-sig-underline"></div>
            <div class="dafam-sig-role-label">Employee 2</div>
          </div>

          <!-- 3. Approved by (General Manager) -->
          <div class="dafam-sig-box">
            <div class="dafam-sig-header">Approved by</div>
            <div class="dafam-sig-canvas-box">
              ${sigs.gm ? `<img src="${sigs.gm}" alt="Tanda Tangan General Manager" class="dafam-sig-render-img">` : '<span class="dafam-no-sig">(Belum ditandatangani)</span>'}
            </div>
            <div class="dafam-sig-underline"></div>
            <div class="dafam-sig-role-label">General Manager</div>
          </div>

          <!-- 4. Acknowledged by (HR Manager) -->
          <div class="dafam-sig-box">
            <div class="dafam-sig-header">Acknowledged by</div>
            <div class="dafam-sig-canvas-box">
              ${sigs.hrm ? `<img src="${sigs.hrm}" alt="Tanda Tangan HR Manager" class="dafam-sig-render-img">` : '<span class="dafam-no-sig">(Belum ditandatangani)</span>'}
            </div>
            <div class="dafam-sig-underline"></div>
            <div class="dafam-sig-role-label">HR Manager</div>
          </div>
        </div>

        <!-- Document Code Footer -->
        <div class="dafam-doc-code-row">
          <span>Alasan: <em>"${swap.reason || 'Tukar jadwal MOD'}"</em></span>
          <span class="dafam-doc-code-text">HRD.18-Rev.00</span>
        </div>
      </div>
    `;
  },

  timeToCron(timeStr) {
    if (!timeStr) return '0 9 * * *';
    const parts = timeStr.split(':');
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return `${m} ${h} * * *`;
  },

  async saveConfig() {
    const activeTemplate = document.getElementById('cfg-template-select')?.value || this.currentTemplateKey || 'MOD1';
    const templateText = document.getElementById('cfg-template-text')?.value || '';

    if (!this.config) this.config = {};
    if (!this.config.messageTemplates) this.config.messageTemplates = {};
    this.config.messageTemplates[activeTemplate] = templateText;

    const timeMod1 = document.getElementById('cfg-time-mod1')?.value || '08:00';
    const timeMod2 = document.getElementById('cfg-time-mod2')?.value || '15:00';
    const timeMod12 = document.getElementById('cfg-time-mod12')?.value || '08:00';
    const timeMod = document.getElementById('cfg-time-mod')?.value || '17:00';

    const newConfig = {
      ...this.config,
      spreadsheet: {
        spreadsheetId: document.getElementById('cfg-sheet-url')?.value.trim() || '',
        sheetUrl: document.getElementById('cfg-sheet-url')?.value.trim() || '',
        scriptWebhookUrl: document.getElementById('cfg-script-webhook')?.value.trim() || '',
        activeSheetName: document.getElementById('cfg-sheet-name')?.value.trim() || (this.matrixMonth + ' ' + this.matrixYear),
        autoSyncMinutes: 30
      },
      waGateway: {
        apiUrl: document.getElementById('cfg-wa-url')?.value.trim() || '',
        apiKey: document.getElementById('cfg-wa-key')?.value.trim() || '',
        sessionId: document.getElementById('cfg-wa-session')?.value.trim() || '',
        targetNumber: document.getElementById('cfg-wa-target')?.value.trim() || '',
        enabled: !!document.getElementById('cfg-wa-enabled')?.checked
      },
      schedules: {
        MOD1: {
          time: timeMod1,
          cron: this.timeToCron(timeMod1),
          label: 'Pagi (MOD 1 - 09:00 - 17:00)',
          enabled: true
        },
        MOD2: {
          time: timeMod2,
          cron: this.timeToCron(timeMod2),
          label: 'Sore (MOD 2 - 16:00 - 23:00)',
          enabled: true
        },
        MOD12: {
          time: timeMod12,
          cron: this.timeToCron(timeMod12),
          label: 'Full Day (MOD 1 & 2 - 09:00 - 23:00)',
          enabled: true
        },
        MOD: {
          time: timeMod,
          cron: this.timeToCron(timeMod),
          label: 'Sore (MOD - 18:00 - 23:00)',
          enabled: true
        }
      },
      messageTemplates: { ...this.config.messageTemplates }
    };

    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newConfig)
      });
      const data = await res.json();
      if (data.success) {
        this.config = data.config || newConfig;
        this.showToast('✅ Pengaturan berhasil disimpan ke Database & Scheduler diperbarui!', 'success');
        this.updateStatusPills();
        await this.loadConfig();
        await this.loadDutyData();
        await this.loadMatrixData();
        this.updateWhatsAppPreview();
      } else {
        this.showToast(`❌ Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    }
  },

  async testGoogleSheetConnection() {
    const btn = document.getElementById('btn-test-sheet');
    const resultBox = document.getElementById('sheet-test-result-box');
    const badgeStatus = document.getElementById('badge-sheet-conn-status');

    const sheetUrl = document.getElementById('cfg-sheet-url')?.value.trim() || '';
    const scriptWebhookUrl = document.getElementById('cfg-script-webhook')?.value.trim() || '';
    const sheetName = document.getElementById('cfg-sheet-name')?.value.trim() || (this.matrixMonth + ' ' + this.matrixYear);

    if (btn) {
      btn.innerHTML = '⏳ Sedang Menguji...';
      btn.disabled = true;
    }
    this.setStatus('🔍 Menguji sambungan dan akses ke Google Sheets...', 'working');
    this.setProgress(45);

    if (resultBox) {
      resultBox.classList.remove('hidden', 'success', 'error');
      resultBox.innerHTML = '⏳ Menghubungi Google Drive & memverifikasi izin akses...';
    }

    try {
      const res = await fetch('/api/sheet/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sheetUrl, scriptWebhookUrl, sheetName })
      });
      const data = await res.json();

      this.setProgress(100, false);

      if (data.connected && data.success) {
        if (badgeStatus) {
          badgeStatus.innerHTML = '🟢 Terhubung';
          badgeStatus.className = 'status-pill status-badge-success';
        }
        if (resultBox) {
          resultBox.className = 'sheet-test-result-box success';
          resultBox.innerHTML = `
            <strong>✅ Sambungan Google Sheet Berhasil!</strong><br>
            • <strong>Metode:</strong> ${data.method || 'Google Drive API'}<br>
            • <strong>Tab Terbaca:</strong> ${data.sheetName || sheetName}<br>
            • <strong>Petugas Ditemukan:</strong> ${data.officersCount || 0} orang<br>
            <span class="text-xs">Data jadwal berhasil disinkronkan ke sistem lokal web secara otomatis.</span>
          `;
        }
        this.setStatus(`✅ Google Sheets Terhubung & Tersinkronisasi (${data.officersCount || 0} Petugas)`, 'ready');
        this.showToast('✅ Google Sheets berhasil terhubung!', 'success');
        await this.loadDutyData();
        await this.loadMatrixData();
      } else {
        if (badgeStatus) {
          badgeStatus.innerHTML = '🔴 Belum Terhubung';
          badgeStatus.className = 'status-pill status-badge-failed';
        }
        if (resultBox) {
          resultBox.className = 'sheet-test-result-box error';
          resultBox.innerHTML = `
            <strong>⚠️ Akses Google Sheet Belum Diberikan</strong><br>
            • <strong>Penyebab:</strong> ${data.error || 'Izin akses privat ditolak Google (404/Restricted)'}.<br>
            • <strong>Solusi:</strong> Tambahkan email di atas ke menu <strong>Bagikan (Share)</strong> pada Google Sheet Anda, atau ubah akses menjadi "Siapa saja yang memiliki link".
          `;
        }
        this.setStatus('⚠️ Google Sheets belum dapat diakses', 'error');
        this.showToast('Akses Google Sheets belum terbuka.', 'error');
      }
    } catch (e) {
      this.setProgress(100, false);
      if (badgeStatus) {
        badgeStatus.innerHTML = '🔴 Error';
        badgeStatus.className = 'status-pill status-badge-failed';
      }
      if (resultBox) {
        resultBox.className = 'sheet-test-result-box error';
        resultBox.innerHTML = `<strong>❌ Terjadi kesalahan:</strong> ${e.message}`;
      }
      this.setStatus(`❌ Error: ${e.message}`, 'error');
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.innerHTML = '🔍 Uji & Hubungkan Sekarang';
        btn.disabled = false;
      }
    }
  },

  normalizeLevel(level) {
    if (!level) return 'Supervisor';
    const str = String(level).trim().toLowerCase();
    if (str.includes('asst') || str.includes('ass ') || str.startsWith('ass') || str.includes('assistant')) {
      return 'Asst Manager';
    }
    if (str.includes('manager') || str.includes('chief') || str.includes('mgr')) {
      return 'Manager';
    }
    if (str.includes('supervisor') || str.includes('spv') || str.includes('leader')) {
      return 'Supervisor';
    }
    return 'Supervisor';
  },

  getLevelWeight(level) {
    const norm = this.normalizeLevel(level);
    if (norm === 'Manager') return 1;
    if (norm === 'Asst Manager') return 2;
    if (norm === 'Supervisor') return 3;
    return 4;
  },

  sortOfficersByLevel(officers) {
    if (!Array.isArray(officers)) return [];
    return [...officers].sort((a, b) => {
      const wa = this.getLevelWeight(a.level);
      const wb = this.getLevelWeight(b.level);
      if (wa !== wb) return wa - wb;
      return (a.name || '').localeCompare(b.name || '');
    });
  },

  async loadMasterOfficers() {
    try {
      const res = await fetch('/api/officers');
      const data = await res.json();
      this.masterOfficers = data.officers || [];
      this.renderMasterOfficersTable(this.masterOfficers);
    } catch (e) {
      console.error('Failed to load master officers:', e);
    }
  },

  renderMasterOfficersTable(list) {
    const tbody = document.getElementById('officers-master-tbody');
    if (!tbody) return;

    const sortedList = this.sortOfficersByLevel(list || []);

    if (!sortedList || sortedList.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4">Belum ada data master karyawan. Klik "➕ Tambah Karyawan" untuk memulai.</td></tr>`;
      return;
    }

    tbody.innerHTML = sortedList.map((o, idx) => {
      const isActive = o.isActive === 1 || o.isActive === true;
      const statusBadge = isActive
        ? '<span class="status-badge-success">Aktif</span>'
        : '<span class="status-badge-failed">Nonaktif</span>';
      
      const toggleBtnText = isActive ? 'Nonaktifkan' : 'Aktifkan';
      const phoneDisplay = o.phone ? `<code>${o.phone}</code>` : '<span class="text-muted">-</span>';

      const normLevel = this.normalizeLevel(o.level);
      let levelBadge = '<span class="badge badge-supervisor">Supervisor</span>';
      if (normLevel === 'Manager') levelBadge = '<span class="badge badge-manager">Manager</span>';
      else if (normLevel === 'Asst Manager') levelBadge = '<span class="badge badge-asst-manager">Asst Manager</span>';

      return `
        <tr data-name="${(o.name || '').toLowerCase()}" data-role="${(o.role || '').toLowerCase()}" data-level="${(normLevel || '').toLowerCase()}">
          <td class="text-center">${idx + 1}</td>
          <td style="text-align:left;"><strong>${o.name}</strong></td>
          <td style="text-align:left;">${o.role}</td>
          <td style="text-align:left;">${levelBadge}</td>
          <td style="text-align:left;">${phoneDisplay}</td>
          <td class="text-center">${statusBadge}</td>
          <td class="text-center" style="white-space:nowrap;">
            <button class="btn btn-tbl-xs btn-outline" onclick="app.openEditOfficerModal(${o.id})" title="Edit Karyawan">✏️</button>
            <button class="btn btn-tbl-xs btn-secondary" onclick="app.toggleOfficerStatus(${o.id}, ${isActive ? 0 : 1})" title="${toggleBtnText}">${isActive ? '⏸️' : '▶️'}</button>
            <button class="btn btn-tbl-xs btn-remove-officer" onclick="app.deleteOfficerMaster(${o.id}, '${(o.name || '').replace(/'/g, "\\'")}')" title="Hapus Permanen">🗑️</button>
          </td>
        </tr>
      `;
    }).join('');
  },

  filterMasterOfficers(query) {
    const q = (query || '').toLowerCase().trim();
    document.querySelectorAll('#officers-master-tbody tr').forEach(tr => {
      const name = tr.getAttribute('data-name') || '';
      const role = tr.getAttribute('data-role') || '';
      const level = tr.getAttribute('data-level') || '';
      tr.style.display = (name.includes(q) || role.includes(q) || level.includes(q)) ? '' : 'none';
    });
  },

  openAddOfficerModal() {
    const titleEl = document.getElementById('modal-officer-title');
    if (titleEl) titleEl.innerText = '➕ Tambah Karyawan Baru';
    document.getElementById('edit-officer-id').value = '';
    document.getElementById('new-officer-name').value = '';
    document.getElementById('new-officer-role').value = '';
    const levelEl = document.getElementById('new-officer-level');
    if (levelEl) levelEl.value = 'Supervisor';
    document.getElementById('new-officer-phone').value = '';
    document.getElementById('new-officer-active').checked = true;
    this.openModal('modal-officer');
    document.getElementById('new-officer-name')?.focus();
  },

  openEditOfficerModal(id) {
    const numId = Number(id);
    const officer = this.masterOfficers.find(o => o.id === numId || o.id === id);
    if (!officer) return;

    const titleEl = document.getElementById('modal-officer-title');
    if (titleEl) titleEl.innerText = '✏️ Edit Data Karyawan';
    document.getElementById('edit-officer-id').value = officer.id;
    document.getElementById('new-officer-name').value = officer.name;
    document.getElementById('new-officer-role').value = officer.role;
    const levelEl = document.getElementById('new-officer-level');
    if (levelEl) {
      levelEl.value = this.normalizeLevel(officer.level);
    }
    document.getElementById('new-officer-phone').value = officer.phone || '';
    document.getElementById('new-officer-active').checked = (officer.isActive === 1 || officer.isActive === true);
    this.openModal('modal-officer');
    document.getElementById('new-officer-name')?.focus();
  },

  closeOfficerModal() {
    this.closeModal('modal-officer');
  },

  async saveOfficerMaster() {
    const id = document.getElementById('edit-officer-id')?.value;
    const name = document.getElementById('new-officer-name')?.value.trim();
    const role = document.getElementById('new-officer-role')?.value.trim();
    const level = document.getElementById('new-officer-level')?.value || 'Supervisor';
    const phone = document.getElementById('new-officer-phone')?.value.trim();
    const isActive = document.getElementById('new-officer-active')?.checked ? 1 : 0;

    if (!name || !role) {
      this.showToast('Nama dan Jabatan wajib diisi!', 'error');
      return;
    }

    const payload = { name, role, level, phone, isActive };
    const url = id ? `/api/officers/${id}` : '/api/officers';
    const method = id ? 'PUT' : 'POST';

    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(data.message || 'Data karyawan berhasil disimpan!', 'success');
        this.closeOfficerModal();
        await this.loadMasterOfficers();

        // Immediately update editor officers if loaded
        if (this.editorOfficers && Array.isArray(this.editorOfficers)) {
          const newName = (name || '').toLowerCase().trim();
          const existingIdx = this.editorOfficers.findIndex(o => (o.name || '').toLowerCase().trim() === newName);
          if (existingIdx === -1 && isActive) {
            this.editorOfficers.push({
              name,
              role,
              level,
              shifts: {}
            });
            this.editorOfficers = this.sortOfficersByLevel(this.editorOfficers);
            const sheetKey = `${this.editorMonth} ${this.editorYear}`;
            if (this.editorDrafts && this.editorDrafts[sheetKey]) {
              this.editorDrafts[sheetKey] = JSON.parse(JSON.stringify(this.editorOfficers));
            }
          } else if (existingIdx !== -1) {
            if (!isActive) {
              const hasShifts = this.editorOfficers[existingIdx].shifts && Object.keys(this.editorOfficers[existingIdx].shifts).length > 0;
              if (!hasShifts) {
                this.editorOfficers.splice(existingIdx, 1);
              }
            } else {
              this.editorOfficers[existingIdx].name = name;
              this.editorOfficers[existingIdx].role = role;
              this.editorOfficers[existingIdx].level = level;
            }
            this.editorOfficers = this.sortOfficersByLevel(this.editorOfficers);
          }
        }

        if (typeof this.renderEditorTable === 'function') {
          this.renderEditorTable();
        }
        if (typeof this.loadMatrixData === 'function') {
          await this.loadMatrixData(this.matrixMonth, this.matrixYear);
        }
      } else {
        this.showToast(`❌ Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    }
  },

  async toggleOfficerStatus(id, newStatus) {
    const officer = this.masterOfficers.find(o => o.id === id);
    if (!officer) return;

    try {
      const res = await fetch(`/api/officers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: officer.name,
          role: officer.role,
          level: officer.level || 'Supervisor',
          phone: officer.phone,
          isActive: newStatus
        })
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(`Status karyawan "${officer.name}" diperbarui!`, 'success');
        await this.loadMasterOfficers();
        if (typeof this.loadEditorData === 'function') {
          await this.loadEditorData();
        }
        if (typeof this.loadMatrixData === 'function') {
          await this.loadMatrixData(this.matrixMonth, this.matrixYear);
        }
      } else {
        this.showToast(`Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    }
  },

  async deleteOfficerMaster(id, name) {
    if (!confirm(`Apakah Anda yakin ingin menghapus "${name}" dari master data karyawan?`)) {
      return;
    }

    try {
      const res = await fetch(`/api/officers/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        this.showToast(`Karyawan "${name}" berhasil dihapus.`, 'success');
        await this.loadMasterOfficers();
        if (typeof this.loadEditorData === 'function') {
          await this.loadEditorData();
        }
        if (typeof this.loadMatrixData === 'function') {
          await this.loadMatrixData(this.matrixMonth, this.matrixYear);
        }
      } else {
        this.showToast(`Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    }
  },

  getNextMonthPeriod() {
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    const monthNamesId = [
      'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
      'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
    ];

    // Real calendar current date (Asia/Jakarta WIB)
    const now = this.currentDate || new Date();
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      month: 'numeric',
      year: 'numeric'
    });
    const parts = formatter.formatToParts(now);
    const calM = parseInt(parts.find(p => p.type === 'month')?.value || (now.getMonth() + 1), 10) - 1;
    const calY = parseInt(parts.find(p => p.type === 'year')?.value || now.getFullYear(), 10);

    let currentMIdx = calM;
    let currentYr = calY;

    // Check if config has an explicit future activeSheetName override
    if (this.config && this.config.spreadsheet && this.config.spreadsheet.activeSheetName) {
      const spParts = this.config.spreadsheet.activeSheetName.split(' ');
      if (spParts.length >= 2) {
        const foundIdx = monthNames.indexOf(spParts[0]);
        const cfgYr = parseInt(spParts[1], 10);
        if (foundIdx !== -1 && !isNaN(cfgYr)) {
          const calTotalMonths = calY * 12 + calM;
          const cfgTotalMonths = cfgYr * 12 + foundIdx;
          if (cfgTotalMonths > calTotalMonths) {
            currentMIdx = foundIdx;
            currentYr = cfgYr;
          }
        }
      }
    }

    let nextMIdx = currentMIdx + 1;
    let nextYr = currentYr;
    if (nextMIdx > 11) {
      nextMIdx = 0;
      nextYr += 1;
    }

    return {
      month: monthNames[nextMIdx],
      monthId: monthNamesId[nextMIdx],
      year: nextYr,
      monthIdx: nextMIdx,
      sheetName: `${monthNames[nextMIdx]} ${nextYr}`,
      currentMonth: monthNames[currentMIdx],
      currentMonthId: monthNamesId[currentMIdx],
      currentYear: currentYr,
      currentMonthIdx: currentMIdx,
      currentSheetName: `${monthNames[currentMIdx]} ${currentYr}`
    };
  },

  switchEditorPeriod(mode = 'next', saveCurrentDraft = true) {
    // 1. Save in-memory draft of currently active period before switching (if allowed)
    if (saveCurrentDraft && this.editorOfficers && this.editorOfficers.length > 0) {
      const currentSheetKey = `${this.editorMonth} ${this.editorYear}`;
      this.editorDrafts[currentSheetKey] = JSON.parse(JSON.stringify(this.editorOfficers));
    }

    this.editorTargetMode = mode;
    const nextInfo = this.getNextMonthPeriod();
    const btnCur = document.getElementById('btn-editor-cur-month');
    const btnNext = document.getElementById('btn-editor-next-month');

    if (mode === 'current') {
      if (btnCur) { btnCur.className = 'btn btn-sm btn-primary active'; }
      if (btnNext) { btnNext.className = 'btn btn-sm btn-outline'; }
      this.editorMonth = nextInfo.currentMonth;
      this.editorYear = nextInfo.currentYear;
    } else {
      if (btnCur) { btnCur.className = 'btn btn-sm btn-outline'; }
      if (btnNext) { btnNext.className = 'btn btn-sm btn-primary active'; }
      this.editorMonth = nextInfo.month;
      this.editorYear = nextInfo.year;
    }
    this.loadEditorData();
  },

  async closeNextMonthTab(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    const nextInfo = this.getNextMonthPeriod();
    const nextSheetKey = `${nextInfo.month} ${nextInfo.year}`;

    // Check if next month is already saved in system
    let hasSavedNext = false;
    try {
      const checkRes = await fetch(`/api/schedule/check?sheet=${encodeURIComponent(nextInfo.sheetName)}`);
      const checkData = await checkRes.json();
      hasSavedNext = !!(checkData && checkData.exists);
    } catch (e) {}

    if (hasSavedNext) {
      this.showToast(`Jadwal ${nextInfo.monthId} ${nextInfo.year} sudah tersimpan di sistem. Gunakan tab "Bulan Sekarang" untuk kembali.`, 'info');
      this.switchEditorPeriod('current', false);
      return;
    }

    // 1. Delete in-memory draft of next month
    delete this.editorDrafts[nextSheetKey];
    this.nextMonthTabOpen = false;

    // 2. Hide next month button group completely
    const groupNext = document.getElementById('group-editor-next-month');
    if (groupNext) groupNext.classList.add('hidden');

    // 3. Show Generate button again
    const btnAutoGen = document.getElementById('btn-auto-generate-schedule');
    if (btnAutoGen) btnAutoGen.classList.remove('hidden');

    // 4. Automatically switch back to current month without re-saving draft
    this.switchEditorPeriod('current', false);
    this.showToast(`Draft jadwal ${nextInfo.monthId} ${nextInfo.year} dihapus & kembali ke jadwal ${nextInfo.currentMonthId} ${nextInfo.currentYear}.`, 'info');
  },

  openNextMonthTab() {
    this.nextMonthTabOpen = true;
    const groupNext = document.getElementById('group-editor-next-month');
    if (groupNext) groupNext.classList.remove('hidden');
    this.switchEditorPeriod('next');
  },

  async loadEditorData(force = false) {
    try {
      const nextInfo = this.getNextMonthPeriod();

      const lblCur = document.getElementById('label-cur-month');
      const lblNext = document.getElementById('label-next-month');
      if (lblCur) lblCur.innerText = `${nextInfo.currentMonthId} ${nextInfo.currentYear}`;
      if (lblNext) lblNext.innerText = `${nextInfo.monthId} ${nextInfo.year}`;

      const groupNext = document.getElementById('group-editor-next-month');
      const btnCloseNext = document.getElementById('btn-close-next-draft');
      const btnAutoGen = document.getElementById('btn-auto-generate-schedule');
      const nextSheetKey = `${nextInfo.month} ${nextInfo.year}`;

      // Check if next month exists: either in-memory draft OR already saved in system
      const hasNextDraft = !force && !!(this.editorDrafts && this.editorDrafts[nextSheetKey] && this.editorDrafts[nextSheetKey].length > 0);
      let hasSavedNext = false;
      try {
        const checkRes = await fetch(`/api/schedule/check?sheet=${encodeURIComponent(nextInfo.sheetName)}`);
        const checkData = await checkRes.json();
        if (checkData && checkData.exists) {
          hasSavedNext = true;
        }
      } catch (err) {
        console.warn('Gagal cek jadwal bulan berikutnya:', err);
      }

      const hasNextAvailable = hasNextDraft || hasSavedNext || this.nextMonthTabOpen;

      if (hasNextAvailable) {
        if (groupNext) groupNext.classList.remove('hidden');
        if (btnCloseNext) {
          // If already saved in system, hide close ✕ button so user doesn't accidentally remove persistent tab
          btnCloseNext.style.display = hasSavedNext ? 'none' : '';
        }
        // If next month already generated/saved, hide the generate button
        if (btnAutoGen) {
          btnAutoGen.classList.add('hidden');
        }
      } else {
        if (groupNext) groupNext.classList.add('hidden');
        // Next month not generated yet: show generate button
        if (btnAutoGen) {
          btnAutoGen.classList.remove('hidden');
        }
      }

      if (!this.editorTargetMode) this.editorTargetMode = 'current';

      // Update button active classes
      const btnCur = document.getElementById('btn-editor-cur-month');
      const btnNext = document.getElementById('btn-editor-next-month');
      if (this.editorTargetMode === 'current') {
        if (btnCur) btnCur.className = 'btn btn-sm btn-primary active';
        if (btnNext) btnNext.className = 'btn btn-sm btn-outline';
        this.editorMonth = nextInfo.currentMonth;
        this.editorYear = nextInfo.currentYear;
      } else {
        if (btnCur) btnCur.className = 'btn btn-sm btn-outline';
        if (btnNext) btnNext.className = 'btn btn-sm btn-primary active';
        this.editorMonth = nextInfo.month;
        this.editorYear = nextInfo.year;
      }

      const sheetName = `${this.editorMonth} ${this.editorYear}`;

      if (force) {
        delete this.editorDrafts[sheetName];
      }

      // Check if we have an in-memory draft preserved
      if (!force && this.editorDrafts && this.editorDrafts[sheetName] && this.editorDrafts[sheetName].length > 0) {
        this.editorOfficers = this.sortOfficersByLevel(JSON.parse(JSON.stringify(this.editorDrafts[sheetName])));
        this.renderEditorTable();
        return;
      }

      const res = await fetch(`/api/schedule/current?sheet=${encodeURIComponent(sheetName)}${force ? '&force=true' : ''}`);
      const data = await res.json();

      const masterLevelMap = {};
      (this.masterOfficers || []).forEach(m => {
        masterLevelMap[(m.name || '').toLowerCase().trim()] = m.level || 'Supervisor';
      });

      if (data.officers && data.officers.length > 0) {
        const existingNames = new Set(data.officers.map(o => (o.name || '').toLowerCase().trim()));
        const enriched = data.officers.map(o => ({
          ...o,
          level: masterLevelMap[(o.name || '').toLowerCase().trim()] || o.level || 'Supervisor'
        }));
        (this.masterOfficers || []).forEach(m => {
          if ((m.isActive === 1 || m.isActive === true) && !existingNames.has((m.name || '').toLowerCase().trim())) {
            enriched.push({
              name: m.name,
              role: m.role,
              level: m.level || 'Supervisor',
              shifts: {}
            });
            existingNames.add((m.name || '').toLowerCase().trim());
          }
        });
        this.editorOfficers = this.sortOfficersByLevel(JSON.parse(JSON.stringify(enriched)));
      } else {
        const activeMasters = this.masterOfficers.filter(o => o.isActive === 1 || o.isActive === true);
        const mapped = activeMasters.map(o => ({
          name: o.name,
          role: o.role,
          level: o.level || 'Supervisor',
          shifts: {}
        }));
        this.editorOfficers = this.sortOfficersByLevel(mapped);
      }

      this.renderEditorTable();
    } catch (e) {
      console.error('Failed to load editor data:', e);
    }
  },

  renderEditorTable() {
    this.editorOfficers = this.sortOfficersByLevel(this.editorOfficers);
    const daysTr = document.getElementById('editor-head-days');
    const datesTr = document.getElementById('editor-head-dates');
    const tbody = document.getElementById('editor-tbody');

    if (!daysTr || !datesTr || !tbody) return;

    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthNamesId = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const monthIdx = monthNames.indexOf(this.editorMonth) !== -1 ? monthNames.indexOf(this.editorMonth) : 10;
    const daysInMonth = new Date(this.editorYear, monthIdx + 1, 0).getDate();
    const indMonthName = monthNamesId[monthIdx] || this.editorMonth;

    const isCur = (this.editorTargetMode === 'current');
    const periodBadge = document.getElementById('editor-period-badge');
    if (periodBadge) {
      if (isCur) {
        periodBadge.innerText = `📅 Mode Edit: ${indMonthName} ${this.editorYear} (Bulan Berjalan)`;
        periodBadge.className = 'status-pill status-badge-warning';
      } else {
        periodBadge.innerText = `📅 Target Jadwal Baru: ${indMonthName} ${this.editorYear} (Bulan Berikutnya)`;
        periodBadge.className = 'status-pill status-badge-success';
      }
    }

    let daysHtml = `<th rowspan="2">Aksi</th><th rowspan="2">Nama Petugas</th><th rowspan="2">Jabatan</th>`;
    let datesHtml = '';

    const dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

    for (let d = 1; d <= 31; d++) {
      if (d <= daysInMonth) {
        const dateObj = new Date(this.editorYear, monthIdx, d);
        const dayStr = dayNames[dateObj.getDay()];
        const isWeekend = (dateObj.getDay() === 0 || dateObj.getDay() === 6);
        const style = isWeekend ? 'style="color:#f43f5e;"' : '';
        datesHtml += `<th ${style} title="${dayStr}">${String(d).padStart(2, '0')}<br><small>${dayStr}</small></th>`;
      } else {
        datesHtml += `<th style="opacity:0.3">-</th>`;
      }
    }
    daysHtml += `<th colspan="31" class="text-center">Tanggal (${indMonthName} ${this.editorYear})</th><th rowspan="2">Total</th>`;

    daysTr.innerHTML = daysHtml;
    datesTr.innerHTML = datesHtml;

    const tfoot = document.getElementById('editor-tfoot');

    if (this.editorOfficers.length === 0) {
      tbody.innerHTML = `<tr><td colspan="35" class="text-center py-4">Belum ada petugas di jadwal ini. Klik "➕ Tambah Petugas" atau "⚡ Generate Otomatis".</td></tr>`;
      if (tfoot) tfoot.innerHTML = '';
      return;
    }

    const dailyCounts = Array(32).fill(0);
    let grandTotal = 0;

    tbody.innerHTML = this.editorOfficers.map((o, oIdx) => {
      let shiftCells = '';
      let totalCount = 0;

      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const rawS = (o.shifts && o.shifts[d]) || '';
          const s = String(rawS).replace(/\s+/g, ' ').trim().toUpperCase();
          const isDouble = /^MOD\s*1\s*[&\/+]\s*2$/.test(s);
          let badge = '';
          if (isDouble) {
            totalCount += 2;
            dailyCounts[d] += 2;
            grandTotal += 2;
            badge = '<span class="matrix-badge-mod12" title="MOD 1 & 2 (Full Day 09:00 - 23:00 WIB)">MOD 1&amp;2</span>';
          } else if (s === 'MOD1') {
            totalCount++;
            dailyCounts[d]++;
            grandTotal++;
            badge = '<span class="matrix-badge-mod1">MOD1</span>';
          } else if (s === 'MOD2') {
            totalCount++;
            dailyCounts[d]++;
            grandTotal++;
            badge = '<span class="matrix-badge-mod2">MOD2</span>';
          } else if (s === 'MOD') {
            totalCount++;
            dailyCounts[d]++;
            grandTotal++;
            badge = '<span class="matrix-badge-mod">MOD</span>';
          }

          shiftCells += `
            <td class="clickable-shift" onclick="app.cycleShift(${oIdx}, ${d})" title="Klik untuk ubah shift (Day ${d})">
              ${badge}
            </td>
          `;
        } else {
          shiftCells += `<td style="opacity:0.2">-</td>`;
        }
      }

      return `
        <tr>
          <td class="text-center">
            <button class="btn-remove-officer" onclick="app.removeOfficer(${oIdx})" title="Hapus Petugas">🗑️</button>
          </td>
          <td><strong>${o.name}</strong></td>
          <td>${o.role}</td>
          ${shiftCells}
          <td class="text-center"><strong>${totalCount}</strong></td>
        </tr>
      `;
    }).join('');

    if (tfoot) {
      let summaryDailyCells = '';
      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const c = dailyCounts[d];
          const badgeClass = c > 1 ? 'matrix-count-badge multi-duty' : (c > 0 ? 'matrix-count-badge has-duty' : 'matrix-count-badge');
          summaryDailyCells += `<td><span class="${badgeClass}" title="Total ${c} petugas pada tanggal ${d}">${c}</span></td>`;
        } else {
          summaryDailyCells += `<td style="opacity:0.2">-</td>`;
        }
      }

      tfoot.innerHTML = `
        <tr class="matrix-summary-row">
          <td></td>
          <td><strong>JUMLAH MOD</strong></td>
          <td><span class="text-muted text-xs">Total Harian</span></td>
          ${summaryDailyCells}
          <td class="text-center"><strong>${grandTotal}</strong></td>
        </tr>
      `;
    }
  },

  cycleShift(officerIdx, day) {
    if (!this.editorOfficers[officerIdx]) return;
    if (!this.editorOfficers[officerIdx].shifts) {
      this.editorOfficers[officerIdx].shifts = {};
    }

    const rawCur = this.editorOfficers[officerIdx].shifts[day] || '';
    const current = String(rawCur).replace(/\s+/g, ' ').trim().toUpperCase();
    const isDouble = /^MOD\s*1\s*[&\/+]\s*2$/.test(current);
    let next = '';
    if (current === '') next = 'MOD1';
    else if (current === 'MOD1') next = 'MOD2';
    else if (current === 'MOD2') next = 'MOD 1 & 2';
    else if (isDouble) next = 'MOD';
    else next = '';

    if (next) {
      this.editorOfficers[officerIdx].shifts[day] = next;
    } else {
      delete this.editorOfficers[officerIdx].shifts[day];
    }

    const currentSheetKey = `${this.editorMonth} ${this.editorYear}`;
    this.editorDrafts[currentSheetKey] = JSON.parse(JSON.stringify(this.editorOfficers));

    this.renderEditorTable();
  },

  removeOfficer(idx) {
    if (!this.editorOfficers[idx]) return;
    const name = this.editorOfficers[idx].name;
    if (confirm(`Apakah Anda yakin ingin menghapus "${name}" dari jadwal ini?`)) {
      this.editorOfficers.splice(idx, 1);
      const currentSheetKey = `${this.editorMonth} ${this.editorYear}`;
      this.editorDrafts[currentSheetKey] = JSON.parse(JSON.stringify(this.editorOfficers));
      this.renderEditorTable();
      this.showToast(`Petugas "${name}" dihapus.`, 'success');
    }
  },

  showConfirmModal({ title, icon = '⚡', heading, message, detailsHtml = '', confirmText = 'Ya, Lanjutkan', confirmClass = 'btn-primary', onConfirm }) {
    const modal = document.getElementById('modal-confirm-action');
    if (!modal) {
      if (confirm(`${heading}\n\n${message}`)) {
        if (typeof onConfirm === 'function') onConfirm();
      }
      return;
    }

    const titleEl = document.getElementById('modal-confirm-title');
    const iconEl = document.getElementById('modal-confirm-icon');
    const headingEl = document.getElementById('modal-confirm-heading');
    const msgEl = document.getElementById('modal-confirm-message');
    const detailsEl = document.getElementById('modal-confirm-details');
    const btnConfirm = document.getElementById('btn-modal-action-confirm');

    if (titleEl) titleEl.innerText = title || 'Konfirmasi Tindakan';
    if (iconEl) iconEl.innerText = icon || '⚡';
    if (headingEl) headingEl.innerText = heading || 'Konfirmasi';
    if (msgEl) msgEl.innerText = message || '';
    if (detailsEl) {
      if (detailsHtml) {
        detailsEl.innerHTML = detailsHtml;
        detailsEl.classList.remove('hidden');
      } else {
        detailsEl.innerHTML = '';
        detailsEl.classList.add('hidden');
      }
    }

    if (btnConfirm) {
      btnConfirm.innerText = confirmText || 'Ya, Lanjutkan';
      btnConfirm.className = `btn ${confirmClass || 'btn-primary'}`;
    }

    this.pendingConfirmCallback = onConfirm;
    this.openModal('modal-confirm-action');
  },

  async autoGenerateSchedule() {
    const nextInfo = this.getNextMonthPeriod();
    const nextSheetKey = `${nextInfo.month} ${nextInfo.year}`;

    // Get active officers to schedule
    let officersToSchedule = [];
    if (this.masterOfficers && this.masterOfficers.length > 0) {
      officersToSchedule = this.masterOfficers.filter(o => o.isActive === 1 || o.isActive === true);
    } else if (this.editorOfficers && this.editorOfficers.length > 0) {
      officersToSchedule = this.editorOfficers;
    }

    if (officersToSchedule.length === 0) {
      this.showToast('Tambahkan minimal 1 petugas aktif terlebih dahulu di Data Karyawan!', 'error');
      return;
    }

    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthIdx = nextInfo.monthIdx;
    const daysInMonth = new Date(nextInfo.year, monthIdx + 1, 0).getDate();

    const detailsHtml = `
      <div><strong>📅 Periode Target Baru:</strong> <span class="badge badge-manager">${nextInfo.monthId} ${nextInfo.year}</span> (Bulan Berikutnya - ${daysInMonth} Hari)</div>
      <div><strong>🛡️ Keamanan Data:</strong> Jadwal bulan berjalan saat ini (<strong>${nextInfo.currentMonthId} ${nextInfo.currentYear}</strong>) tetap aktif, aman & tidak berubah.</div>
      <div><strong>👥 Petugas Aktif:</strong> ${officersToSchedule.length} Karyawan Terdaftar</div>
      <div class="mt-1"><strong>⚡ Aturan Pola Rotasi:</strong></div>
      <ul>
        <li><strong>Sabtu & Minggu (Weekend):</strong> 2 Shift per hari (MOD1 Pagi 09:00 - 17:00 &amp; MOD2 Sore 16:00 - 23:00) atau bisa diedit manual menjadi <strong>MOD 1 &amp; 2 (Full Day 09:00 - 23:00)</strong></li>
        <li><strong>Senin - Jumat (Weekday):</strong> 1 Petugas per hari (MOD Sore 18:00 - 23:00)</li>
        <li><strong>Urutan Rotasi:</strong> Mengikuti hierarki Level & Jarak Shift Bulan Sebelumnya (${nextInfo.currentMonthId} ${nextInfo.currentYear}) secara adil</li>
      </ul>
    `;

    this.showConfirmModal({
      title: '⚡ Generate Rotasi Jadwal Bulan Berikutnya',
      icon: '⚡',
      heading: `Generate Jadwal Bulan Berikutnya (${nextInfo.monthId} ${nextInfo.year})?`,
      message: `Sistem akan membuatkan draf rotasi jadwal untuk bulan berikutnya (${nextInfo.monthId} ${nextInfo.year}) dengan memperhitungkan jarak tugas bulan sebelumnya agar adil.`,
      detailsHtml,
      confirmText: `Generate Jadwal ${nextInfo.monthId} ⚡`,
      confirmClass: 'btn-primary',
      onConfirm: async () => {
        this.closeModal('modal-confirm-action');
        this.setStatus(`⏳ Meng-generate rotasi otomatis ${nextInfo.monthId} ${nextInfo.year}...`, 'working');
        try {
          const res = await fetch('/api/schedule/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              month: nextInfo.month,
              year: nextInfo.year,
              officers: officersToSchedule
            })
          });
          const data = await res.json();
          if (data.success) {
            const masterLevelMap = {};
            (this.masterOfficers || []).forEach(m => {
              masterLevelMap[(m.name || '').toLowerCase().trim()] = m.level || 'Supervisor';
            });
            const enriched = (data.schedule.officers || []).map(o => ({
              ...o,
              level: masterLevelMap[(o.name || '').toLowerCase().trim()] || o.level || 'Supervisor'
            }));
            
            const sortedOfficers = this.sortOfficersByLevel(enriched);
            this.editorDrafts[nextSheetKey] = JSON.parse(JSON.stringify(sortedOfficers));
            this.nextMonthTabOpen = true;
            this.editorTargetMode = 'next';
            this.editorMonth = nextInfo.month;
            this.editorYear = nextInfo.year;
            this.editorOfficers = sortedOfficers;

            // Activate next month tab in switcher UI
            const btnCur = document.getElementById('btn-editor-cur-month');
            const btnNext = document.getElementById('btn-editor-next-month');
            const groupNext = document.getElementById('group-editor-next-month');
            const btnAutoGen = document.getElementById('btn-auto-generate-schedule');
            if (btnCur) btnCur.className = 'btn btn-sm btn-outline';
            if (btnNext) btnNext.className = 'btn btn-sm btn-primary active';
            if (groupNext) groupNext.classList.remove('hidden');
            if (btnAutoGen) btnAutoGen.classList.add('hidden');

            this.renderEditorTable();
            this.showToast(`⚡ Draf jadwal ${nextInfo.monthId} ${nextInfo.year} berhasil dibuat! Silakan periksa atau klik Simpan.`, 'success');
            this.setStatus(`🟢 Draf jadwal ${nextInfo.monthId} ${nextInfo.year} siap (Klik Simpan untuk menyimpan permanen).`, 'ready');
          } else {
            this.showToast(`Gagal generate: ${data.error}`, 'error');
            this.setStatus(`❌ Gagal generate: ${data.error}`, 'error');
          }
        } catch (e) {
          this.showToast(`Error: ${e.message}`, 'error');
        }
      }
    });
  },

  async saveEditorSchedule() {
    const nextInfo = this.getNextMonthPeriod();
    const isCur = (this.editorTargetMode === 'current');
    const sheetName = `${this.editorMonth} ${this.editorYear}`;
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthNamesId = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const monthIdx = monthNames.indexOf(this.editorMonth) !== -1 ? monthNames.indexOf(this.editorMonth) : (isCur ? nextInfo.currentMonthIdx : nextInfo.monthIdx);
    const indMonthName = monthNamesId[monthIdx] || this.editorMonth;

    let shiftCount = 0;
    this.editorOfficers.forEach(o => {
      if (o.shifts) {
        shiftCount += Object.keys(o.shifts).length;
      }
    });

    const detailsHtml = `
      <div><strong>📅 Periode Jadwal:</strong> <span class="badge ${isCur ? 'badge-supervisor' : 'badge-manager'}">${indMonthName} ${this.editorYear}</span> (${isCur ? 'Bulan Berjalan' : 'Bulan Berikutnya'})</div>
      <div><strong>👥 Total Petugas:</strong> ${this.editorOfficers.length} Petugas (${shiftCount} Shift Terjadwal)</div>
      <div><strong>💾 Tujuan Penyimpanan:</strong> Database Lokal & Siap Ditampilkan di Kalender Matrix</div>
    `;

    this.showConfirmModal({
      title: isCur ? '💾 Simpan Jadwal Bulan Berjalan' : '💾 Simpan Jadwal Bulan Berikutnya',
      icon: '💾',
      heading: `Simpan Jadwal ${indMonthName} ${this.editorYear} ke Sistem?`,
      message: `Perubahan jadwal untuk ${indMonthName} ${this.editorYear} akan disimpan secara permanen ke database dan langsung dapat dilihat di Kalender Matrix & Dashboard.`,
      detailsHtml,
      confirmText: `Simpan Jadwal ${indMonthName} 💾`,
      confirmClass: 'btn-primary',
      onConfirm: async () => {
        this.closeModal('modal-confirm-action');
        const btn = document.getElementById('btn-save-editor-schedule');
        if (btn) {
          btn.innerHTML = '⏳ Menyimpan Jadwal...';
          btn.disabled = true;
        }
        this.setStatus(`💾 Menyimpan jadwal ${sheetName}...`, 'working');

        try {
          const res = await fetch('/api/schedule/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sheetName,
              officers: this.editorOfficers
            })
          });
          if (res.status === 401) {
            this.showToast('⚠️ Sesi login berakhir. Silakan login kembali.', 'error');
            this.showLoginOverlay();
            return;
          }
          const data = await res.json();
          if (data.success) {
            delete this.editorDrafts[sheetName];
            this.showToast(data.message || `✅ Jadwal ${indMonthName} ${this.editorYear} berhasil disimpan!`, 'success');
            this.setStatus(`🟢 Jadwal ${indMonthName} ${this.editorYear} tersimpan aktif.`, 'ready');
            await this.loadDutyData();
            await this.loadMatrixData(this.editorMonth, this.editorYear);

            // Keep next month tab visible and ensure buttons state is correct
            const groupNext = document.getElementById('group-editor-next-month');
            const btnCloseNext = document.getElementById('btn-close-next-draft');
            const btnAutoGen = document.getElementById('btn-auto-generate-schedule');
            if (groupNext) groupNext.classList.remove('hidden');
            if (btnCloseNext) btnCloseNext.style.display = 'none';
            if (btnAutoGen) btnAutoGen.classList.add('hidden');
          } else {
            this.showToast(`❌ Gagal simpan: ${data.error}`, 'error');
            this.setStatus(`❌ Gagal simpan: ${data.error}`, 'error');
          }
        } catch (e) {
          this.showToast(`Error: ${e.message}`, 'error');
        } finally {
          if (btn) {
            btn.innerHTML = '💾 Simpan Jadwal ke Sistem';
            btn.disabled = false;
          }
        }
      }
    });
  },

  exportCsv() {
    const sheetName = `${this.editorMonth} ${this.editorYear}`;
    window.open(`/api/schedule/export?sheet=${encodeURIComponent(sheetName)}`, '_blank');
  },

  async syncCurrentEditorSheet() {
    const sheetName = `${this.editorMonth} ${this.editorYear}`;
    const btn = document.getElementById('btn-sync-editor-sheet');
    const originalText = btn ? btn.innerHTML : '🔄 Tarik dari Google Sheet';
    if (btn) {
      btn.innerHTML = '🔄 Menarik...';
      btn.disabled = true;
    }
    this.setStatus(`🔄 Mengambil jadwal ${sheetName} dari Google Sheet...`, 'working');
    try {
      const res = await fetch(`/api/schedule/current?sheet=${encodeURIComponent(sheetName)}&force=true`);
      const data = await res.json();
      if (data && data.officers && data.officers.length > 0) {
        delete this.editorDrafts[sheetName];
        await this.loadEditorData(true);
        await this.loadDutyData(true);
        await this.loadMatrixData(this.editorMonth, this.editorYear, true);
        this.showToast(`✅ Jadwal ${sheetName} berhasil ditarik langsung dari Google Sheet (${data.officers.length} Petugas)!`, 'success');
        this.setStatus(`✅ Jadwal ${sheetName} berhasil disinkronkan dari Google Sheet`, 'ready');
      } else {
        this.showToast(`⚠️ Tidak ada data jadwal ditemukan di Google Sheet untuk ${sheetName}.`, 'warning');
        this.setStatus(`⚠️ Data tidak ditemukan untuk ${sheetName}`, 'ready');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
      this.setStatus(`❌ Gagal tarik dari Google Sheet: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.innerHTML = originalText;
        btn.disabled = false;
      }
    }
  },

  showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.className = `toast ${type}`;
    toast.innerText = message;
    toast.classList.remove('hidden');

    setTimeout(() => {
      toast.classList.add('hidden');
    }, 4000);
  },

  updateUserProfileUI() {
    if (!this.currentUser) return;
    const name = this.currentUser.name || this.currentUser.username || 'User';
    const username = this.currentUser.username || 'user';
    const isAdmin = this.currentUser.role === 'admin';
    const role = isAdmin ? 'Admin' : 'Operator';
    const initial = name.charAt(0).toUpperCase();

    const avatarEl = document.getElementById('top-user-avatar');
    if (avatarEl) avatarEl.innerText = initial || '👤';

    const nameEl = document.getElementById('top-user-name');
    if (nameEl) nameEl.innerText = name;

    const roleEl = document.getElementById('top-user-role');
    if (roleEl) {
      roleEl.innerText = role;
      roleEl.className = `user-role-badge ${isAdmin ? 'admin' : 'operator'}`;
    }

    const menuFullnameEl = document.getElementById('menu-user-fullname');
    if (menuFullnameEl) menuFullnameEl.innerText = name;

    const menuUsernameEl = document.getElementById('menu-user-username');
    if (menuUsernameEl) menuUsernameEl.innerText = `@${username}`;

    const userMgmtBtn = document.getElementById('btn-open-user-mgmt');
    if (userMgmtBtn) {
      userMgmtBtn.style.display = isAdmin ? 'flex' : 'none';
    }

    // Hide or show Settings tab based on role
    const navSettingsBtn = document.getElementById('nav-item-settings');
    if (navSettingsBtn) {
      navSettingsBtn.style.display = isAdmin ? 'flex' : 'none';
    }

    // If non-admin is currently on settings tab, redirect to tab-today
    if (!isAdmin && document.getElementById('tab-settings')?.classList.contains('active')) {
      this.switchTab('tab-today');
    }
  },

  async submitLogin() {
    const usernameInput = document.getElementById('login-username');
    const passwordInput = document.getElementById('login-password');
    const alertBox = document.getElementById('login-alert-box');
    const btnSubmit = document.getElementById('btn-login-submit');

    const username = usernameInput?.value.trim();
    const password = passwordInput?.value.trim();

    if (!username || !password) {
      if (alertBox) {
        alertBox.innerText = 'Username dan password wajib diisi!';
        alertBox.classList.remove('hidden');
      }
      return;
    }

    if (btnSubmit) {
      btnSubmit.innerHTML = '⏳ Memeriksa Akun...';
      btnSubmit.disabled = true;
    }
    if (alertBox) alertBox.classList.add('hidden');

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();

      if (data.success && data.user) {
        this.currentUser = data.user;
        localStorage.setItem('mod_auth_user', JSON.stringify(data.user));
        this.updateUserProfileUI();
        this.hideLoginOverlay();
        if (usernameInput) usernameInput.value = '';
        if (passwordInput) passwordInput.value = '';
        this.showToast(`Selamat datang, ${data.user.name || data.user.username}! 🎉`, 'success');
        this.loadInitialData();
      } else {
        if (alertBox) {
          alertBox.innerText = `❌ ${data.error || 'Username atau password salah'}`;
          alertBox.classList.remove('hidden');
        }
      }
    } catch (e) {
      if (alertBox) {
        alertBox.innerText = `❌ Terjadi kesalahan: ${e.message}`;
        alertBox.classList.remove('hidden');
      }
    } finally {
      if (btnSubmit) {
        btnSubmit.innerHTML = '🚀 Masuk ke Sistem';
        btnSubmit.disabled = false;
      }
    }
  },

  openModal(modalId) {
    if (!modalId) return;
    const modal = document.getElementById(modalId);
    if (modal) {
      modal.classList.remove('hidden');
      modal.style.display = 'flex';
      modal.style.visibility = 'visible';
      modal.style.pointerEvents = 'auto';
    }
  },

  closeModal(modalId) {
    const id = modalId || 'modal-send';
    const modal = document.getElementById(id);
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
      modal.style.visibility = 'hidden';
      modal.style.pointerEvents = 'none';
    }
  },

  toggleUserDropdown(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    const menu = document.getElementById('user-dropdown-menu');
    if (menu) {
      const isHidden = menu.classList.contains('hidden') || menu.style.display === 'none';
      if (isHidden) {
        menu.classList.remove('hidden');
        menu.style.display = 'block';
        menu.style.visibility = 'visible';
        menu.style.pointerEvents = 'auto';
      } else {
        menu.classList.add('hidden');
        menu.style.display = 'none';
        menu.style.visibility = 'hidden';
        menu.style.pointerEvents = 'none';
      }
    }
  },

  hideUserDropdown() {
    const menu = document.getElementById('user-dropdown-menu');
    if (menu) {
      menu.classList.add('hidden');
      menu.style.display = 'none';
      menu.style.visibility = 'hidden';
      menu.style.pointerEvents = 'none';
    }
  },

  async logout(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch (err) {}
    localStorage.removeItem('mod_auth_user');
    this.currentUser = null;
    this.hideUserDropdown();
    
    // Close any open modals
    document.querySelectorAll('.modal-backdrop').forEach(m => {
      m.classList.add('hidden');
      m.style.display = 'none';
      m.style.visibility = 'hidden';
      m.style.pointerEvents = 'none';
    });

    window.location.replace('/login');
  },

  openChangePasswordModal(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    this.hideUserDropdown();
    const alertBox = document.getElementById('alert-change-pwd');
    if (alertBox) alertBox.classList.add('hidden');
    const pwdCurrent = document.getElementById('pwd-current');
    if (pwdCurrent) pwdCurrent.value = '';
    const pwdNew = document.getElementById('pwd-new');
    if (pwdNew) pwdNew.value = '';
    const pwdConfirm = document.getElementById('pwd-confirm');
    if (pwdConfirm) pwdConfirm.value = '';

    this.openModal('modal-change-password');
    setTimeout(() => { pwdCurrent?.focus(); }, 120);
  },

  async submitChangePassword() {
    const alertBox = document.getElementById('alert-change-pwd');
    const pwdCurrent = document.getElementById('pwd-current')?.value;
    const pwdNew = document.getElementById('pwd-new')?.value;
    const pwdConfirm = document.getElementById('pwd-confirm')?.value;
    const btn = document.getElementById('btn-submit-change-pwd');

    if (!pwdCurrent || !pwdNew) {
      if (alertBox) {
        alertBox.innerText = 'Semua kolom password wajib diisi!';
        alertBox.classList.remove('hidden');
      }
      return;
    }

    if (pwdNew !== pwdConfirm) {
      if (alertBox) {
        alertBox.innerText = 'Password baru dan konfirmasi password tidak cocok!';
        alertBox.classList.remove('hidden');
      }
      return;
    }

    if (pwdNew.length < 4) {
      if (alertBox) {
        alertBox.innerText = 'Password baru minimal 4 karakter!';
        alertBox.classList.remove('hidden');
      }
      return;
    }

    if (btn) {
      btn.innerHTML = '⏳ Menyimpan...';
      btn.disabled = true;
    }

    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: this.currentUser?.username,
          currentPassword: pwdCurrent,
          newPassword: pwdNew
        })
      });
      const data = await res.json();

      if (data.success) {
        this.closeModal('modal-change-password');
        this.showToast('✅ Password berhasil diperbarui!', 'success');
      } else {
        if (alertBox) {
          alertBox.innerText = `❌ ${data.error || 'Gagal mengubah password'}`;
          alertBox.classList.remove('hidden');
        }
      }
    } catch (e) {
      if (alertBox) {
        alertBox.innerText = `❌ Terjadi kesalahan: ${e.message}`;
        alertBox.classList.remove('hidden');
      }
    } finally {
      if (btn) {
        btn.innerHTML = 'Simpan Password Baru';
        btn.disabled = false;
      }
    }
  },

  async openUsersManagementModal(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    this.hideUserDropdown();
    this.openModal('modal-users-management');
    await this.loadUsersList();
  },

  async loadUsersList() {
    const modalTbody = document.getElementById('users-table-tbody');
    const settingsTbody = document.getElementById('settings-users-tbody');
    if (modalTbody) modalTbody.innerHTML = '<tr><td colspan="6" class="text-center py-4">Memuat data pengguna...</td></tr>';
    if (settingsTbody) settingsTbody.innerHTML = '<tr><td colspan="6" class="text-center py-4">Memuat data pengguna...</td></tr>';

    try {
      const res = await fetch('/api/users');
      const data = await res.json();
      const users = data.users || [];

      if (users.length === 0) {
        const emptyHtml = '<tr><td colspan="6" class="text-center py-4">Belum ada data pengguna.</td></tr>';
        if (modalTbody) modalTbody.innerHTML = emptyHtml;
        if (settingsTbody) settingsTbody.innerHTML = emptyHtml;
        return;
      }

      const rowsHtml = users.map((u, idx) => {
        const isCurrent = this.currentUser && (this.currentUser.id === u.id || this.currentUser.username === u.username);
        const roleBadge = u.role === 'admin' 
          ? '<span class="status-badge-success">Administrator</span>' 
          : '<span class="status-badge-info">Operator</span>';
        const dateStr = u.createdAt ? new Date(u.createdAt).toLocaleDateString('id-ID') : '-';

        return `
          <tr>
            <td class="text-center">${idx + 1}</td>
            <td><strong>${u.username}</strong> ${isCurrent ? '<span class="badge">Anda</span>' : ''}</td>
            <td>${u.name || '-'}</td>
            <td>${roleBadge}</td>
            <td>${dateStr}</td>
            <td class="text-center" style="white-space:nowrap;">
              <button class="btn btn-tbl-xs btn-outline" onclick="app.openEditUserModal(${u.id}, '${(u.username||'').replace(/'/g, "\\'")}', '${(u.name||'').replace(/'/g, "\\'")}', '${u.role}')" title="Edit Data Pengguna">✏️</button>
              <button class="btn btn-tbl-xs btn-secondary" onclick="app.openResetUserPwdModal(${u.id}, '${(u.username||'').replace(/'/g, "\\'")}')" title="Reset Password">🔑</button>
              ${!isCurrent ? `<button class="btn btn-tbl-xs btn-remove-officer" onclick="app.deleteUser(${u.id}, '${(u.username||'').replace(/'/g, "\\'")}')" title="Hapus Pengguna">🗑️</button>` : ''}
            </td>
          </tr>
        `;
      }).join('');

      if (modalTbody) modalTbody.innerHTML = rowsHtml;
      if (settingsTbody) settingsTbody.innerHTML = rowsHtml;
    } catch (e) {
      const errHtml = `<tr><td colspan="6" class="text-center py-4 text-danger">Gagal memuat pengguna: ${e.message}</td></tr>`;
      if (modalTbody) modalTbody.innerHTML = errHtml;
      if (settingsTbody) settingsTbody.innerHTML = errHtml;
    }
  },

  openCreateUserModal() {
    const titleEl = document.getElementById('modal-user-form-title');
    if (titleEl) titleEl.innerText = '➕ Tambah Pengguna Baru';
    
    document.getElementById('form-user-id').value = '';
    const userInp = document.getElementById('form-user-username');
    if (userInp) {
      userInp.value = '';
      userInp.disabled = false;
    }
    document.getElementById('form-user-name').value = '';
    document.getElementById('form-user-pwd').value = '';
    
    const pwdGroup = document.getElementById('group-form-user-pwd');
    if (pwdGroup) pwdGroup.style.display = 'block';

    document.getElementById('form-user-role').value = 'operator';
    this.openModal('modal-user-form');
    userInp?.focus();
  },

  openEditUserModal(id, username, name, role) {
    const titleEl = document.getElementById('modal-user-form-title');
    if (titleEl) titleEl.innerText = '✏️ Edit Data Pengguna';

    document.getElementById('form-user-id').value = id;
    const userInp = document.getElementById('form-user-username');
    if (userInp) {
      userInp.value = username;
      userInp.disabled = true;
    }
    document.getElementById('form-user-name').value = name;
    
    // Hide password field for edit (use Reset Password modal instead)
    const pwdGroup = document.getElementById('group-form-user-pwd');
    if (pwdGroup) pwdGroup.style.display = 'none';

    document.getElementById('form-user-role').value = role || 'operator';
    this.openModal('modal-user-form');
    document.getElementById('form-user-name')?.focus();
  },

  async saveUserForm() {
    const id = document.getElementById('form-user-id')?.value;
    const username = document.getElementById('form-user-username')?.value.trim();
    const name = document.getElementById('form-user-name')?.value.trim();
    const password = document.getElementById('form-user-pwd')?.value.trim();
    const role = document.getElementById('form-user-role')?.value || 'operator';
    const btn = document.getElementById('btn-save-user-form');

    if (!id && (!username || !password)) {
      this.showToast('Username dan password wajib diisi!', 'error');
      return;
    }

    if (!name) {
      this.showToast('Nama lengkap wajib diisi!', 'error');
      return;
    }

    if (btn) {
      btn.innerHTML = '⏳ Menyimpan...';
      btn.disabled = true;
    }

    try {
      let res, data;
      if (id) {
        res = await fetch(`/api/users/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, role })
        });
      } else {
        res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, name, password, role })
        });
      }
      data = await res.json();

      if (data.success) {
        this.closeModal('modal-user-form');
        this.showToast(id ? 'Data pengguna berhasil diperbarui!' : 'Pengguna baru berhasil ditambahkan!', 'success');
        await this.loadUsersList();
      } else {
        this.showToast(`❌ Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.innerHTML = 'Simpan Pengguna';
        btn.disabled = false;
      }
    }
  },

  openResetUserPwdModal(id, username) {
    document.getElementById('reset-target-user-id').value = id;
    const targetNameEl = document.getElementById('reset-target-username');
    if (targetNameEl) targetNameEl.innerText = username;
    const pwdInp = document.getElementById('reset-new-password');
    if (pwdInp) pwdInp.value = '';

    this.openModal('modal-reset-user-pwd');
    pwdInp?.focus();
  },

  async submitResetUserPwd() {
    const id = document.getElementById('reset-target-user-id')?.value;
    const newPassword = document.getElementById('reset-new-password')?.value.trim();
    const btn = document.getElementById('btn-submit-reset-pwd');

    if (!newPassword || newPassword.length < 4) {
      this.showToast('Password baru minimal 4 karakter!', 'error');
      return;
    }

    if (btn) {
      btn.innerHTML = '⏳ Mereset...';
      btn.disabled = true;
    }

    try {
      const res = await fetch(`/api/users/${id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword })
      });
      const data = await res.json();

      if (data.success) {
        this.closeModal('modal-reset-user-pwd');
        this.showToast('✅ Password pengguna berhasil direset!', 'success');
      } else {
        this.showToast(`❌ Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btn) {
        btn.innerHTML = 'Reset Password';
        btn.disabled = false;
      }
    }
  },

  async deleteUser(id, username) {
    if (!confirm(`Apakah Anda yakin ingin menghapus pengguna "${username}"?`)) {
      return;
    }

    try {
      const res = await fetch(`/api/users/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        this.showToast(`Pengguna "${username}" berhasil dihapus.`, 'success');
        await this.loadUsersList();
      } else {
        this.showToast(`❌ Gagal: ${data.error}`, 'error');
      }
    } catch (e) {
      this.showToast(`Error: ${e.message}`, 'error');
    }
  }
};

// Expose app to window global scope for inline HTML onclick compatibility
window.app = app;

document.addEventListener('DOMContentLoaded', () => {
  app.init();
});
