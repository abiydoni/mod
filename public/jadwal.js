const jadwalApp = {
  currentDate: new Date(),
  matrixMonth: 'October',
  matrixYear: 2026,
  cachedMatrix: null,
  masterOfficers: [],
  sigPads: {}, // { p1: { canvas, ctx, hasDrawn, strokes }, ... }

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
    this.matrixMonth = monthNames[mIdx] || 'November';
    this.matrixYear = yr || 2026;

    const mSelect = document.getElementById('matrix-month');
    const ySelect = document.getElementById('matrix-year');
    if (mSelect) mSelect.value = this.matrixMonth;
    if (ySelect) ySelect.value = String(this.matrixYear);
  },

  async init() {
    this.initCurrentPeriod();
    await this.loadInitialData();
    this.initSignaturePads();
    this.initPwa();

    window.addEventListener('resize', () => {
      const modal = document.getElementById('modal-change-schedule');
      if (modal && !modal.classList.contains('hidden')) {
        ['p1', 'p2', 'gm', 'hrm'].forEach(k => {
          const c = document.getElementById(`sig-canvas-${k}`);
          if (c) this.resizeCanvas(c);
        });
      }
    });

    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        const modal = document.getElementById('modal-change-schedule');
        if (modal && !modal.classList.contains('hidden')) {
          ['p1', 'p2', 'gm', 'hrm'].forEach(k => {
            const c = document.getElementById(`sig-canvas-${k}`);
            if (c) this.resizeCanvas(c);
          });
        }
      }, 250);
    });
  },

  async loadInitialData() {
    await Promise.allSettled([
      this.loadMasterOfficers(),
      this.loadMatrix()
    ]);
  },

  async loadMasterOfficers() {
    try {
      const res = await fetch('/api/officers');
      const data = await res.json();
      this.masterOfficers = data.officers || [];
    } catch (e) {
      console.error('Failed to load officers:', e);
    }
  },

  normalizeLevel(level) {
    if (!level) return 'Supervisor';
    const str = level.toString().toLowerCase().trim();
    if (str.includes('asst') || str.includes('assistant') || str.includes('ast')) {
      return 'Asst Manager';
    }
    if (str.includes('manager') || str.includes('chief') || str.includes('head') || str.includes('gm')) {
      return 'Manager';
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
      return (a.name || '').localeCompare(b.name || '', 'id');
    });
  },

  async loadMatrix(force = false) {
    const mSelect = document.getElementById('matrix-month');
    const ySelect = document.getElementById('matrix-year');
    if (mSelect) this.matrixMonth = mSelect.value;
    if (ySelect) this.matrixYear = parseInt(ySelect.value, 10);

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

      const txtSource = document.getElementById('txt-matrix-source');
      if (txtSource) {
        const srcLabel = data.source === 'live_google_sheet' ? 'Google Sheets (Live)' : 'Database Lokal';
        txtSource.innerText = `📊 Sumber: ${srcLabel}`;
      }

      this.renderMatrixTable(data);
      if (force) {
        this.showToast(`✅ Kalender ${this.matrixMonth} ${this.matrixYear} berhasil dimuat!`, 'success');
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
      tbody.innerHTML = `<tr><td colspan="36" class="text-center py-4">Belum ada data jadwal untuk ${indMonthName} ${targetYear}.</td></tr>`;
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

  filterMatrix(query) {
    const q = (query || '').toLowerCase().trim();
    document.querySelectorAll('#matrix-tbody tr').forEach(tr => {
      const name = tr.getAttribute('data-name') || '';
      tr.style.display = name.includes(q) ? '' : 'none';
    });
  },

  shareWhatsAppLink() {
    const url = `${window.location.origin}/jadwal`;
    const text = `🏨 *PORTAL JADWAL MANAGER ON DUTY (MOD)*\n━━━━━━━━━━━━━━━━━━━━━━━━━━\nLihat jadwal harian dan kalender matrix bulanan lengkap secara online:\n\n🔗 ${url}\n\n_(Dapat dibuka langsung di HP)_\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n_Sistem Informasi MOD Dafam Hotel_`;

    if (navigator.share) {
      navigator.share({
        title: 'Jadwal Petugas MOD Dafam',
        text: text,
        url: url
      }).catch(() => {
        const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
        window.open(waUrl, '_blank');
      });
    } else {
      const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
      window.open(waUrl, '_blank');
    }
  },

  // ==========================================
  // PAPERLESS DIGITAL SIGNATURE & CHANGE SCHEDULE
  // ==========================================
  initSignaturePads() {
    ['p1', 'p2', 'gm', 'hrm'].forEach(key => {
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

      // Mouse Listeners
      canvas.addEventListener('mousedown', startDraw);
      canvas.addEventListener('mousemove', draw);
      canvas.addEventListener('mouseup', endDraw);
      canvas.addEventListener('mouseleave', endDraw);

      // Touch Listeners (Mobile optimized)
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
        statusEl.innerHTML = '✅ Sudah tanda tangan';
      }
    } else {
      card?.classList.remove('signed');
      if (statusEl) {
        statusEl.className = 'sig-status waiting';
        statusEl.innerHTML = 'Belum tanda tangan';
      }
    }
  },

  updateValidationState() {
    let signedCount = 0;
    ['p1', 'p2', 'gm', 'hrm'].forEach(k => {
      if (this.sigPads[k] && this.sigPads[k].hasDrawn) signedCount++;
    });

    const badge = document.getElementById('sig-counter-badge');
    if (badge) {
      badge.innerText = `${signedCount} / 4`;
      if (signedCount === 4) {
        badge.className = 'sig-counter-badge complete';
        badge.innerText = '✅ 4 / 4 Lengkap';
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
          sigBanner.innerHTML = 'Silakan bubuhkan tanda tangan di bawah';
        }
      } else {
        sigSection.classList.add('sig-locked');
        if (sigBanner) {
          sigBanner.className = 'sig-lock-banner';
          sigBanner.innerHTML = 'Lengkapi data di atas untuk membuka tanda tangan';
        }
      }
    }

    
    // Update Stepper
    const step1 = document.getElementById('cs-step-1');
    const step2 = document.getElementById('cs-step-2');
    const step3 = document.getElementById('cs-step-3');

    if (app && target) {
      step1?.classList.add('completed');
      step2?.classList.add('active');
    } else {
      step1?.classList.remove('completed');
      step2?.classList.remove('active');
    }

    if (isPihakComplete) {
      step2?.classList.add('completed');
      step3?.classList.add('active');
    } else {
      step2?.classList.remove('completed');
      step3?.classList.remove('active');
    }

    if (signedCount === 4) {
      step3?.classList.add('completed');
    } else {
      step3?.classList.remove('completed');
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

  escapeHtml(str) {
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
          activeOpts.push(`<option value="${this.escapeHtml(name)}" disabled>${this.escapeHtml(name)} — (Sudah dipilih di pihak lain)</option>`);
        } else {
          activeOpts.push(`<option value="${this.escapeHtml(name)}">${this.escapeHtml(name)} — ${this.escapeHtml(previewDates + extra)}</option>`);
        }
      } else {
        emptyOpts.push(`<option value="" disabled>${this.escapeHtml(name)} — (Tidak ada jadwal MOD tersisa)</option>`);
      }
    });

    let html = `<option value="">${this.escapeHtml(placeholder)}</option>`;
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
      : this.masterOfficers;

    const prevApp = preserveSelection ? (appSelect?.value || '') : '';
    const prevTarget = preserveSelection ? (targetSelect?.value || '') : '';

    if (appSelect) {
      appSelect.innerHTML = this.buildOfficerOptionsHtml(officers, prevTarget, '-- Pilih Nama Pemohon --');
      if (prevApp && Array.from(appSelect.options).some(o => o.value === prevApp && !o.disabled)) {
        appSelect.value = prevApp;
      }
    }
    if (targetSelect) {
      const currentApp = appSelect?.value || '';
      targetSelect.innerHTML = this.buildOfficerOptionsHtml(officers, currentApp, '-- Pilih Nama Pengganti --');
      if (prevTarget && prevTarget.toLowerCase() !== currentApp.toLowerCase() && Array.from(targetSelect.options).some(o => o.value === prevTarget && !o.disabled)) {
        targetSelect.value = prevTarget;
      }
    }

    const period = this.getActiveSchedulePeriod();
    const periodBadge = document.getElementById('cs-period-badge');
    if (periodBadge) {
      if (period.isPastMonth) {
        periodBadge.innerHTML = `<span>⚠️ Periode <strong>${this.escapeHtml(period.monthId)} ${period.year}</strong> sudah berlalu — pilih bulan aktif untuk tukar jadwal.</span>`;
      } else {
        const activeCount = (officers || []).filter(o => this.getDetectedDatesForOfficer(o.name).length > 0).length;
        periodBadge.innerHTML = `<span>📅 Deteksi otomatis: <strong>${this.escapeHtml(period.monthId)} ${period.year}</strong></span><span>✅ ${activeCount} petugas terjadwal</span>`;
      }
    }
  },

  async openChangeScheduleModal() {
    // Ensure schedule matrix is loaded before populating
    if (!this.cachedMatrix || !Array.isArray(this.cachedMatrix.officers) || this.cachedMatrix.officers.length === 0) {
      await this.loadMatrix(false);
    }

    this.refreshOfficerDropdowns(false);

    // Reset stale inputs from previous swap session
    const dateFromEl = document.getElementById('cs-date-from');
    const dateToEl = document.getElementById('cs-date-to');
    const reasonEl = document.getElementById('cs-reason');
    const previewCard = document.getElementById('cs-swap-preview-card');
    const b1 = document.getElementById('cs-p1-badge');
    const b2 = document.getElementById('cs-p2-badge');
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
    const sf1 = document.getElementById('cs-shift-from');
    const st1 = document.getElementById('cs-shift-to');
    const sf2 = document.getElementById('cs-shift-from-2');
    const st2 = document.getElementById('cs-shift-to-2');
    if (sf1) sf1.value = '';
    if (st1) st1.value = '';
    if (sf2) sf2.value = '';
    if (st2) st2.value = '';
    const lbl1 = document.getElementById('lbl-sig-p1-name');
    const lbl2 = document.getElementById('lbl-sig-p2-name');
    if (lbl1) lbl1.innerText = '-';
    if (lbl2) lbl2.innerText = '-';
    if (reasonEl) reasonEl.value = 'Tukar jadwal MOD';
    if (previewCard) previewCard.classList.add('hidden');
    if (b1) { b1.innerHTML = ''; b1.classList.add('hidden'); }
    if (b2) { b2.innerHTML = ''; b2.classList.add('hidden'); }
    document.querySelectorAll('.cs-chip.active').forEach(btn => btn.classList.remove('active'));

    document.getElementById('modal-change-schedule')?.classList.remove('hidden');

    // Silent fresh check in background so detected dates always match live server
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

    // Re-initialize / re-scale canvas dimensions after modal unhides
    setTimeout(() => {
      ['p1', 'p2', 'gm', 'hrm'].forEach(k => {
        const c = document.getElementById(`sig-canvas-${k}`);
        if (c) this.resizeCanvas(c);
        this.clearSig(k);
      });
      this.updateValidationState();
    }, 100);
  },

  closeChangeScheduleModal() {
    document.getElementById('modal-change-schedule')?.classList.add('hidden');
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

    const officers = (this.cachedMatrix && this.cachedMatrix.officers && this.cachedMatrix.officers.length > 0)
      ? this.cachedMatrix.officers
      : (this.masterOfficers || []);

    const officer = officers.find(o => (o.name || '').toLowerCase().trim() === name.toLowerCase());
    const detected = this.getDetectedDatesForOfficer(name);

    let levelBadge = '';
    let roleHtml = '';
    if (officer) {
      const normLevel = this.normalizeLevel(officer.level);
      levelBadge = '<span class="badge badge-supervisor">Supervisor</span>';
      if (normLevel === 'Manager') levelBadge = '<span class="badge badge-manager">Manager</span>';
      else if (normLevel === 'Asst Manager') levelBadge = '<span class="badge badge-asst-manager">Asst Manager</span>';
      roleHtml = `<span class="cs-officer-role">${this.escapeHtml(officer.role || 'Petugas MOD')}</span>`;
    }

    const datesHtml = detected.length > 0
      ? `<div class="cs-detected-dates"><span>📅 Terdeteksi:</span>${detected.map(d => `<span class="cs-detected-chip ${d.isFullDouble ? 'chip-mod12' : ''}">${this.escapeHtml(d.shortLabel)}</span>`).join('')}</div>`
      : '<div class="cs-detected-dates" style="color:#fbbf24;">⚠️ Tidak ada jadwal MOD aktif di bulan ini</div>';

    badgeEl.innerHTML = `
      <div class="cs-officer-info-pill">
        ${levelBadge}
        ${roleHtml}
      </div>
      ${datesHtml}
    `;
    badgeEl.classList.remove('hidden');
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

    // Show P2 second-date selector when P1 chose full MOD 1 & 2 and P2 chose a single shift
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
            `<option value="${s.dateStr}" data-shift="${s.shift}">${this.escapeHtml(s.label)}</option>`
          ).join('');
          if (prevVal && allP2.some(s => s.dateStr === prevVal)) {
            dt2El.value = prevVal;
          } else if (allP2.length === 1) {
            // Auto-detect & select the only remaining MOD date for balance!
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
          dt2El.innerHTML = '<option value="">-- Tidak ada tanggal lain --</option>';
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

    // Show P1 second-date selector when P2 chose full MOD 1 & 2 and P1 chose a single shift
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
            `<option value="${s.dateStr}" data-shift="${s.shift}">${this.escapeHtml(s.label)}</option>`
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
          df2El.innerHTML = '<option value="">-- Tidak ada tanggal lain --</option>';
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
    this.updateSwapPreview();
    this.updateValidationState();
  },

  onDateTo2Change() {
    const el = document.getElementById('cs-date-to-2');
    const opt = el ? el.options[el.selectedIndex] : null;
    const shiftEl = document.getElementById('cs-shift-to-2');
    if (shiftEl) shiftEl.value = opt?.getAttribute('data-shift') || '';
    this.updateSwapPreview();
    this.updateValidationState();
  },

  updateSwapPreview() {
    const appName = document.getElementById('cs-applicant')?.value.trim();
    const dateFromEl = document.getElementById('cs-date-from');
    const dateFromOpt = dateFromEl ? dateFromEl.options[dateFromEl.selectedIndex] : null;
    const dateFrom = dateFromEl?.value;
    const shiftFrom = dateFromOpt?.getAttribute('data-shift') || document.getElementById('cs-shift-from')?.value || 'MOD';

    const dateFrom2El = document.getElementById('cs-date-from-2');
    const dateFrom2Opt = dateFrom2El ? dateFrom2El.options[dateFrom2El.selectedIndex] : null;
    const dateFrom2 = dateFrom2El?.value || '';
    const shiftFrom2 = dateFrom2Opt?.getAttribute('data-shift') || '';

    const targetName = document.getElementById('cs-target')?.value.trim();
    const dateToEl = document.getElementById('cs-date-to');
    const dateToOpt = dateToEl ? dateToEl.options[dateToEl.selectedIndex] : null;
    const dateTo = dateToEl?.value;
    const shiftTo = dateToOpt?.getAttribute('data-shift') || document.getElementById('cs-shift-to')?.value || 'MOD';

    const dateTo2El = document.getElementById('cs-date-to-2');
    const dateTo2Opt = dateTo2El ? dateTo2El.options[dateTo2El.selectedIndex] : null;
    const dateTo2 = dateTo2El?.value || '';
    const shiftTo2 = dateTo2Opt?.getAttribute('data-shift') || '';

    const card = document.getElementById('cs-swap-preview-card');
    if (!card) return;

    if (appName && targetName && dateFrom && dateTo) {
      const shiftLabels = { 'MOD1': 'MOD 1 (09:00 - 17:00)', 'MOD2': 'MOD 2 (16:00 - 23:00)', 'MOD 1 & 2': 'MOD 1 & 2 (09:00 - 23:00)', 'MOD 1&2': 'MOD 1 & 2 (09:00 - 23:00)', 'MOD1&2': 'MOD 1 & 2 (09:00 - 23:00)', 'MOD': 'MOD (18:00 - 23:00)' };
      
      const p1NameEl = document.getElementById('prev-p1-name');
      const p1ShiftEl = document.getElementById('prev-p1-shift');
      const p1DateEl = document.getElementById('prev-p1-date');
      if (p1NameEl) p1NameEl.innerText = appName;
      if (p1ShiftEl) {
        p1ShiftEl.innerText = dateFrom2
          ? `${shiftLabels[shiftFrom] || shiftFrom} + ${shiftLabels[shiftFrom2] || shiftFrom2}`
          : (shiftLabels[shiftFrom] || `Shift ${shiftFrom}`);
      }
      if (p1DateEl) {
        p1DateEl.innerText = dateFrom2
          ? `${this.formatIndonesianDateStr(dateFrom)} & ${this.formatIndonesianDateStr(dateFrom2)}`
          : this.formatIndonesianDateStr(dateFrom);
      }

      const p2NameEl = document.getElementById('prev-p2-name');
      const p2ShiftEl = document.getElementById('prev-p2-shift');
      const p2DateEl = document.getElementById('prev-p2-date');
      if (p2NameEl) p2NameEl.innerText = targetName;
      if (p2ShiftEl) {
        p2ShiftEl.innerText = dateTo2
          ? `${shiftLabels[shiftTo] || shiftTo} + ${shiftLabels[shiftTo2] || shiftTo2}`
          : (shiftLabels[shiftTo] || `Shift ${shiftTo}`);
      }
      if (p2DateEl) {
        p2DateEl.innerText = dateTo2
          ? `${this.formatIndonesianDateStr(dateTo)} & ${this.formatIndonesianDateStr(dateTo2)}`
          : this.formatIndonesianDateStr(dateTo);
      }

      const balEl = document.getElementById('cs-swap-balance-note');
      if (balEl) {
        const w1 = (this.isFullDoubleShift(shiftFrom) ? 2 : 1) + (dateFrom2 ? 1 : 0);
        const w2 = (this.isFullDoubleShift(shiftTo) ? 2 : 1) + (dateTo2 ? 1 : 0);
        if (w1 === w2 && w1 === 2) {
          balEl.style.background = 'rgba(16, 185, 129, 0.16)';
          balEl.style.color = '#34d399';
          balEl.innerText = '✅ Bobot Seimbang: 2 Shift ⇄ 2 Shift';
          balEl.classList.remove('hidden');
        } else if (w1 !== w2) {
          balEl.style.background = 'rgba(245, 158, 11, 0.16)';
          balEl.style.color = '#fbbf24';
          balEl.innerText = `ℹ️ Bobot ${w1} Shift ⇄ ${w2} Shift (pilih Tanggal ke-2 atau opsi "Hanya MOD 1 / MOD 2" agar seimbang)`;
          balEl.classList.remove('hidden');
        } else {
          balEl.classList.add('hidden');
        }
      }

      card.classList.remove('hidden');
    } else {
      card.classList.add('hidden');
    }
  },

  setQuickReason(reason) {
    const reasonInput = document.getElementById('cs-reason');
    if (reasonInput) {
      reasonInput.value = reason;
    }
    document.querySelectorAll('.cs-chip').forEach(btn => {
      if (btn.innerText.includes(reason)) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
    this.updateValidationState();
  },

  scrollToMatrix() {
    this.closeChangeScheduleModal();
    const el = document.getElementById('matrix-table');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
          },


  // PWA Support & Install Notification
  deferredPrompt: null,
  initPwa() {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (isStandalone) {
      console.log('App running in standalone PWA mode');
      return;
    }

    // Register Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').then((reg) => {
        console.log('Service Worker registered:', reg.scope);
      }).catch((err) => {
        console.log('Service Worker registration skipped:', err);
      });
    }

    const banner = document.getElementById('pwa-install-banner');
    if (!banner) return;

    // Listen for native beforeinstallprompt (Chrome / Android / Edge)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      if (sessionStorage.getItem('pwa_dismissed') !== '1') {
        banner.classList.remove('hidden');
      }
    });

    // Handle "Instal" button click
    const btnInstall = document.getElementById('btn-pwa-install');
    if (btnInstall) {
      btnInstall.addEventListener('click', async () => {
        if (this.deferredPrompt) {
          this.deferredPrompt.prompt();
          const { outcome } = await this.deferredPrompt.userChoice;
          console.log('PWA prompt outcome:', outcome);
          this.deferredPrompt = null;
          this.dismissPwaBanner();
        } else {
          // iOS Safari fallback or manual
          const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
          if (isIOS) {
            alert('📲 Untuk memasang di iPhone/iPad:\n1. Tekan ikon Bagikan (Share) di bawah layar Safari.\n2. Pilih "Tambah ke Layar Utama" (Add to Home Screen).');
          } else {
            alert('📲 Untuk memasang aplikasi:\nTekan menu browser (ikon titik 3 di kanan atas) lalu pilih "Instal Aplikasi" atau "Tambahkan ke Layar Utama".');
          }
        }
      });
    }

    // On mobile devices, show notification banner after a brief gentle delay
    setTimeout(() => {
      const isMobile = window.innerWidth <= 768 || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (isMobile && sessionStorage.getItem('pwa_dismissed') !== '1' && !isStandalone) {
        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
        if (isIOS) {
          const desc = document.getElementById('pwa-banner-desc');
          if (desc) desc.innerText = 'Tekan ikon Share lalu "Tambah ke Layar Utama"';
        }
        banner.classList.remove('hidden');
      }
    }, 1200);

    window.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      this.dismissPwaBanner();
      this.showToast('✅ Aplikasi Jadwal MOD berhasil dipasang!', 'success');
    });
  },

  dismissPwaBanner() {
    const banner = document.getElementById('pwa-install-banner');
    if (banner) banner.classList.add('hidden');
    sessionStorage.setItem('pwa_dismissed', '1');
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
      dateSelect.innerHTML = `<option value="${only.dateStr}" data-shift="${only.shift}" selected>${this.escapeHtml(only.label)}</option>`;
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
      // Single date with MOD 1 & 2 -> lock to that exact date, auto-select Full Day, allow switching Full / MOD1 / MOD2
      dateSelect.innerHTML = availableShifts.map((s, idx) =>
        `<option value="${s.dateStr}" data-shift="${s.shift}"${idx === 0 ? ' selected' : ''}>${this.escapeHtml(s.label)}</option>`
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

    // Multiple real MOD dates -> user can ONLY choose from their detected dates
    dateSelect.innerHTML = `<option value="">-- Pilih dari ${detectedDates.length} Jadwal MOD Terdeteksi --</option>` + availableShifts.map(s =>
      `<option value="${s.dateStr}" data-shift="${s.shift}">${this.escapeHtml(s.label)}</option>`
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
    this.updateSwapPreview();
  },

  onDateFromChange() {
    const dateSelect = document.getElementById('cs-date-from');
    const selectedOpt = dateSelect?.options[dateSelect.selectedIndex];
    const shiftKey = selectedOpt?.getAttribute('data-shift') || '';
    const shiftSelect = document.getElementById('cs-shift-from');
    if (shiftSelect) shiftSelect.value = shiftKey;
    this.syncSecondDateSelectors();
    this.updateSwapPreview();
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
    this.updateSwapPreview();
  },

  onDateToChange() {
    const dateSelect = document.getElementById('cs-date-to');
    const selectedOpt = dateSelect?.options[dateSelect.selectedIndex];
    const shiftKey = selectedOpt?.getAttribute('data-shift') || '';
    const shiftSelect = document.getElementById('cs-shift-to');
    if (shiftSelect) shiftSelect.value = shiftKey;
    this.syncSecondDateSelectors();
    this.updateSwapPreview();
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
      this.showToast('📋 Pesan perubahan jadwal berhasil disalin ke clipboard!', 'success');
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

    // Verify signatures (Order: P1, P2, GM, HRM)
    const signatures = {};
    const sigNames = {
      p1: 'Pihak 1 (Pemohon)',
      p2: 'Pihak 2 (Pengganti)',
      gm: 'General Manager (Approved by)',
      hrm: 'HR Manager (Acknowledged by)'
    };
    for (const key of ['p1', 'p2', 'gm', 'hrm']) {
      const pad = this.sigPads[key];
      if (!pad || !pad.hasDrawn) {
        this.showToast(`Tanda tangan ${sigNames[key] || key.toUpperCase()} belum lengkap!`, 'error');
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
      const activeSheetName = (this.cachedMatrix && this.cachedMatrix.sheetName)
        ? this.cachedMatrix.sheetName
        : `${this.matrixMonth} ${this.matrixYear}`;
      const dateFrom2El = document.getElementById('cs-date-from-2');
      const dateFrom2Opt = dateFrom2El ? dateFrom2El.options[dateFrom2El.selectedIndex] : null;
      const dateFrom2 = dateFrom2El?.value || null;
      const shiftFrom2 = dateFrom2 ? (dateFrom2Opt?.getAttribute('data-shift') || 'MOD') : null;

      const dateTo2El = document.getElementById('cs-date-to-2');
      const dateTo2Opt = dateTo2El ? dateTo2El.options[dateTo2El.selectedIndex] : null;
      const dateTo2 = dateTo2El?.value || null;
      const shiftTo2 = dateTo2 ? (dateTo2Opt?.getAttribute('data-shift') || 'MOD') : null;

      const payload = {
        sheetName: activeSheetName,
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
        if (data.googleSync && !data.googleSync.success) {
          this.showToast(`⚠️ ${data.message || 'Tersimpan di Web, tetapi gagal sinkron ke Google Sheet!'}`, 'error');
        } else {
          this.showToast('🎉 Perubahan jadwal berhasil disetujui 4 Pihak & otomatis terkirim ke WhatsApp Group!', 'success');
        }
        this.closeChangeScheduleModal();
        if (data.schedule && Array.isArray(data.schedule.officers)) {
          this.cachedMatrix = data.schedule;
          this.renderMatrixTable(data.schedule);
        } else {
          await this.loadMatrix(false);
        }
      } else {
        this.showToast(data.error || 'Gagal menerapkan perubahan jadwal.', 'error');
      }
    } catch (e) {
      console.error('Submit change request error:', e);
      this.showToast(`Error: ${e.message}`, 'error');
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        this.updateValidationState();
      }
    }
  },

  showToast(message, type = 'info') {
    const toast = document.getElementById('toast');
    if (toast) {
      toast.innerText = message;
      toast.className = `toast ${type === 'success' ? 'toast-success' : (type === 'error' ? 'toast-error' : '')}`;
      toast.classList.remove('hidden');
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        toast.classList.add('hidden');
      }, 3500);
    }
  }
};

document.addEventListener('DOMContentLoaded', () => {
  jadwalApp.init();
});
