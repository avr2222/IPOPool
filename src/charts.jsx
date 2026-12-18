/* ============================================================
   IPO Pool — SVG charts (no external libs)
   ============================================================ */
const { useState, useId, useMemo } = React;

// ---- Area / line chart ----
function AreaChart({ data, w = 520, h = 180, pad = 10, color = 'var(--brand)', fmt }) {
  const uid = useId().replace(/:/g, '');
  const [hi, setHi] = useState(null);
  if (!data || !data.length) return null;
  const vals = data.map(d => d.v);
  const rawMax = Math.max(...vals);
  const rawMin = Math.min(0, ...vals);
  const max = rawMax > 0 ? rawMax * 1.14 : (rawMax === 0 ? 1 : 0);
  const min = rawMin < 0 ? rawMin * 1.18 : 0;
  const span = (max - min) || 1;
  const innerH = h - 30;
  const x = i => data.length > 1 ? pad + (i * (w - pad * 2)) / (data.length - 1) : w / 2;
  const y = v => innerH - ((v - min) / span) * (innerH - 12) + 4;
  const zeroY = y(0);
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(data.length - 1).toFixed(1)},${zeroY.toFixed(1)} L${x(0).toFixed(1)},${zeroY.toFixed(1)} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={`g${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.18" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map(t => (
        <line key={t} x1={pad} x2={w - pad} y1={4 + (innerH - 4) * t} y2={4 + (innerH - 4) * t}
          stroke="var(--border)" strokeWidth="1" strokeDasharray="2 4" />
      ))}
      {min < 0 && (
        <line x1={pad} x2={w - pad} y1={zeroY} y2={zeroY} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 3" />
      )}
      <path d={area} fill={`url(#g${uid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
        style={{ '--len': '1200', strokeDasharray: 1200, animation: 'drawLine 1.1s ease forwards' }} />
      {data.map((d, i) => {
        const tipX = Math.min(Math.max(x(i) - 38, 2), w - 78);
        const tipY = Math.max(y(d.v) - 30, 2);
        return (
          <g key={i} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} style={{ cursor: 'pointer' }}>
            <rect x={x(i) - (w / data.length) / 2} y="0" width={w / data.length} height={h} fill="transparent" />
            <circle cx={x(i)} cy={y(d.v)} r={hi === i ? 5 : 3} fill="var(--surface)" stroke={d.v < 0 ? 'var(--loss)' : color} strokeWidth="2.5" />
            <text x={x(i)} y={h - 2} textAnchor="middle" fontSize="11" fill="var(--ink-3)" fontWeight="600">{d.m}</text>
            {hi === i && (
              <g>
                <rect x={tipX} y={tipY} width="76" height="22" rx="6" fill="var(--surface)" stroke="var(--border-strong)" strokeWidth="1" />
                <text x={tipX + 38} y={tipY + 15} textAnchor="middle" fontSize="11" fill={d.v < 0 ? 'var(--loss)' : 'var(--ink)'} fontWeight="800">{fmt ? fmt(d.v) : d.v}</text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ---- Grouped bar chart ----
function BarChart({ data, keys, colors, w = 520, h = 190, fmt }) {
  const [hi, setHi] = useState(null);
  if (!data || !data.length) return null;
  const max = Math.max(1, ...data.flatMap(d => keys.map(k => d[k] || 0))) * 1.18;
  const innerH = h - 28, pad = 8;
  const groupW = (w - pad * 2) / data.length;
  const bw = Math.min(28, Math.max(10, (groupW - 14) / keys.length));
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} style={{ overflow: 'visible' }}>
      {[0.5, 1].map(t => (
        <line key={t} x1={pad} x2={w - pad} y1={12 + (innerH - 12) * (1 - t)} y2={12 + (innerH - 12) * (1 - t)}
          stroke="var(--border)" strokeWidth="1" strokeDasharray="2 4" />
      ))}
      {data.map((d, i) => {
        const gx = pad + i * groupW + groupW / 2;
        const totalW = keys.length * bw + (keys.length - 1) * 5;
        const isHi = hi === i;
        const tipText = keys.map(k => (fmt ? fmt(d[k]) : d[k])).join(' / ');
        const tipW = Math.max(58, tipText.length * 7 + 16);
        const tipX = Math.min(Math.max(gx - tipW / 2, 2), w - tipW - 2);
        return (
          <g key={i} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} style={{ cursor: 'pointer' }}>
            <rect x={pad + i * groupW} y="0" width={groupW} height={h} fill="transparent" />
            {keys.map((k, j) => {
              const val = d[k] || 0;
              const bh = (val / max) * (innerH - 14);
              const bx = gx - totalW / 2 + j * (bw + 5);
              const by = innerH - bh + 4;
              return (
                <g key={k}>
                  <rect x={bx} y={by} width={bw} height={Math.max(bh, val > 0 ? 3 : 1)} rx="3"
                    fill={colors[j]} opacity={hi === null || isHi ? 1 : 0.42}>
                    <title>{k}: {fmt ? fmt(val) : val}</title>
                  </rect>
                  {val > 0 && groupW >= 52 && (
                    <text x={bx + bw / 2} y={Math.max(by - 4, 10)} textAnchor="middle" fontSize="9.5"
                      fill={j === 1 ? 'var(--brand)' : 'var(--ink-3)'} fontWeight="700">{val}</text>
                  )}
                </g>
              );
            })}
            <text x={gx} y={h - 2} textAnchor="middle" fontSize="11" fill="var(--ink-3)" fontWeight="600">{d.m}</text>
            {isHi && (
              <g>
                <rect x={tipX} y="2" width={tipW} height="20" rx="6" fill="var(--surface)" stroke="var(--border-strong)" strokeWidth="1" />
                <text x={tipX + tipW / 2} y="15" textAnchor="middle" fontSize="10.5" fill="var(--ink)" fontWeight="800">{tipText}</text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ---- Donut ----
function Donut({ segments, size = 168, stroke = 22, centerLabel, centerSub }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const total = segments.reduce((s, x) => s + x.v, 0);
  let acc = 0;
  const labelSize = Math.max(15, Math.round(size * 0.12));
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        {segments.map((s, i) => {
          const frac = total > 0 ? s.v / total : 0;
          const dash = `${frac * c} ${c}`;
          const off = -acc * c;
          acc += frac;
          return (
            <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={stroke}
              strokeDasharray={dash} strokeDashoffset={off} strokeLinecap="butt"
              style={{ '--circ': c, animation: `sweep 1s ${i * 0.12}s ease both` }} />
          );
        })}
      </svg>
      {centerLabel != null && (
        <div style={{ position: 'absolute', inset: stroke + 4, display: 'grid', placeItems: 'center', textAlign: 'center', pointerEvents: 'none' }}>
          <div>
            <div className="num" style={{ fontSize: labelSize, fontWeight: 800, color: 'var(--ink)', whiteSpace: 'nowrap' }}>{centerLabel}</div>
            {centerSub && <div style={{ fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 600, marginTop: 2 }}>{centerSub}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Sparkline ----
function Sparkline({ data, w = 96, h = 30, color = 'var(--brand)', up = true }) {
  const max = Math.max(...data), min = Math.min(...data);
  const x = i => (i * w) / (data.length - 1);
  const y = v => h - ((v - min) / (max - min || 1)) * (h - 4) - 2;
  const line = data.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const col = up ? 'var(--profit)' : 'var(--loss)';
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
      <path d={line} fill="none" stroke={col} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// ---- Shareable Crisp PNG Scorecard Renderer (Canvas 2D, 2x HiDPI) ----
const SummaryCardPng = (() => {
  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const TONE = {
    profit: { fg: '#0B8A4B', bg: '#ECFDF5', bd: '#A7F3D0' },
    loss:   { fg: '#DC2626', bg: '#FEF2F2', bd: '#FECACA' },
    warn:   { fg: '#B45309', bg: '#FFFBEB', bd: '#FDE68A' },
    brand:  { fg: '#0B8A4B', bg: '#ECFDF5', bd: '#6EE7B7' },
    muted:  { fg: '#64748B', bg: '#F8FAFC', bd: '#E2E8F0' },
    ink:    { fg: '#0F172A', bg: '#FFFFFF', bd: '#E2E8F0' },
  };

  function rrect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function wrapLines(ctx, text, maxW) {
    const words = String(text || '').split(/\s+/);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (ctx.measureText(next).width <= maxW || !cur) cur = next;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function fitText(ctx, text, maxW) {
    const s = String(text == null ? '' : text);
    if (ctx.measureText(s).width <= maxW) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, Math.max(1, lo)) + '…';
  }

  function drawPass(ctx, spec, W, pad, measureOnly) {
    const innerW = W - pad * 2;
    let y = pad;

    if (!measureOnly) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, W, spec._h || 800);
      // Top emerald accent bar
      const g = ctx.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, '#109E56');
      g.addColorStop(1, '#076B39');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, 8);
    }

    y += 6;
    // Header row: Title + IPO Pool pill
    ctx.font = `800 13px ${FONT}`;
    const pillTxt = spec.brandLabel || 'IPO Pool';
    const pillW = ctx.measureText(pillTxt).width + 24;
    if (!measureOnly) {
      ctx.fillStyle = '#ECFDF5';
      rrect(ctx, W - pad - pillW, y, pillW, 28, 14);
      ctx.fill();
      ctx.strokeStyle = '#A7F3D0';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#0B8A4B';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillTxt, W - pad - pillW / 2, y + 14.5);
    }

    ctx.font = `800 22px ${FONT}`;
    const titleLines = wrapLines(ctx, spec.title || 'IPO Pool Summary', innerW - pillW - 14);
    titleLines.forEach((ln, idx) => {
      if (!measureOnly) {
        ctx.fillStyle = '#0F172A';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(ln, pad, y + idx * 28);
      }
    });
    y += Math.max(28, titleLines.length * 28) + 4;

    if (spec.subtitle) {
      ctx.font = `600 13.5px ${FONT}`;
      const subLines = wrapLines(ctx, spec.subtitle, innerW);
      subLines.forEach((ln, idx) => {
        if (!measureOnly) {
          ctx.fillStyle = '#475569';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(ln, pad, y + idx * 19);
        }
      });
      y += subLines.length * 19 + 8;
    }

    // Wrapped winner/status badges
    if (spec.badges && spec.badges.length) {
      ctx.font = `700 12px ${FONT}`;
      let bx = pad, by = y;
      const bh = 24, gap = 7;
      for (const b of spec.badges) {
        const bw = ctx.measureText(b).width + 18;
        if (bx > pad && bx + bw > W - pad) { bx = pad; by += bh + gap; }
        if (!measureOnly) {
          ctx.fillStyle = '#ECFDF5';
          rrect(ctx, bx, by, bw, bh, 12);
          ctx.fill();
          ctx.strokeStyle = '#A7F3D0';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = '#0B8A4B';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(b, bx + 9, by + bh / 2 + 0.5);
        }
        bx += bw + gap;
      }
      y = by + bh + 14;
    } else {
      y += 6;
    }

    // KPI strip
    if (spec.kpis && spec.kpis.length) {
      const n = spec.kpis.length;
      const kgap = 10;
      const kw = (innerW - kgap * (n - 1)) / n;
      const kh = 62;
      spec.kpis.forEach((k, i) => {
        const t = TONE[k.tone] || TONE.ink;
        const kx = pad + i * (kw + kgap);
        if (!measureOnly) {
          ctx.fillStyle = k.tone === 'ink' || !k.tone ? '#F8FAFC' : t.bg;
          rrect(ctx, kx, y, kw, kh, 10);
          ctx.fill();
          ctx.strokeStyle = t.bd;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.font = `600 11.5px ${FONT}`;
          ctx.fillStyle = '#64748B';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(fitText(ctx, k.label, kw - 22), kx + 12, y + 11);
          ctx.font = `800 18px ${FONT}`;
          ctx.fillStyle = t.fg;
          ctx.fillText(fitText(ctx, k.value, kw - 22), kx + 12, y + 31);
        }
      });
      y += kh + 18;
    }

    // Table sections
    (spec.sections || []).forEach(sec => {
      if (sec.heading) {
        if (!measureOnly) {
          ctx.font = `800 14px ${FONT}`;
          ctx.fillStyle = '#0F172A';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(sec.heading, pad, y);
        }
        y += 24;
      }

      const hdrH = 34, rowH = 36, padX = 12;
      const allRows = [...(sec.rows || []), ...(sec.footerRows || [])];
      const totalH = hdrH + allRows.length * rowH;

      // Compute column X offsets & widths
      const fracs = sec.colFracs || sec.headers.map(() => 1 / sec.headers.length);
      const colWidths = fracs.map(fr => fr * innerW);
      const colXs = [];
      let cx = pad;
      colWidths.forEach(w => { colXs.push(cx); cx += w; });

      if (!measureOnly) {
        ctx.save();
        rrect(ctx, pad, y, innerW, totalH, 10);
        ctx.clip();

        // Header fill
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(pad, y, innerW, hdrH);
        ctx.font = `700 11px ${FONT}`;
        ctx.fillStyle = '#64748B';
        ctx.textBaseline = 'middle';
        sec.headers.forEach((h, ci) => {
          const al = (sec.aligns || [])[ci] || 'l';
          ctx.textAlign = al === 'r' ? 'right' : 'left';
          const tx = al === 'r' ? colXs[ci] + colWidths[ci] - padX : colXs[ci] + padX;
          ctx.fillText(String(h).toUpperCase(), tx, y + hdrH / 2);
        });

        let ry = y + hdrH;
        const paintRow = (r, isFooter, isLastFooter) => {
          ctx.fillStyle = isFooter ? (isLastFooter ? '#ECFDF5' : '#F8FAFC') : '#FFFFFF';
          ctx.fillRect(pad, ry, innerW, rowH);
          ctx.strokeStyle = isFooter ? '#CBD5E1' : '#E2E8F0';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(pad, ry);
          ctx.lineTo(pad + innerW, ry);
          ctx.stroke();

          r.forEach((cell, ci) => {
            const obj = (cell && typeof cell === 'object') ? cell : { text: cell };
            const toneColor = obj.tone ? (TONE[obj.tone]?.fg || '#0F172A') : (isFooter ? '#0F172A' : '#1E293B');
            const weight = (obj.bold || isFooter) ? '800' : (ci === 0 ? '700' : '600');
            ctx.font = `${weight} ${obj.mono ? `12.5px ${MONO}` : `13px ${FONT}`}`;
            ctx.fillStyle = toneColor;
            ctx.textBaseline = 'middle';
            const al = (sec.aligns || [])[ci] || 'l';
            ctx.textAlign = al === 'r' ? 'right' : 'left';
            const tx = al === 'r' ? colXs[ci] + colWidths[ci] - padX : colXs[ci] + padX;
            ctx.fillText(fitText(ctx, obj.text, colWidths[ci] - padX * 1.6), tx, ry + rowH / 2);
          });
          ry += rowH;
        };

        (sec.rows || []).forEach(r => paintRow(r, false, false));
        (sec.footerRows || []).forEach((r, fi) => paintRow(r, true, fi === (sec.footerRows || []).length - 1));

        ctx.restore();
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        rrect(ctx, pad, y, innerW, totalH, 10);
        ctx.stroke();
      }
      y += totalH + 18;
    });

    if (spec.footnote) {
      ctx.font = `500 11.5px ${FONT}`;
      const fLines = wrapLines(ctx, spec.footnote, innerW);
      fLines.forEach((ln, idx) => {
        if (!measureOnly) {
          ctx.fillStyle = '#64748B';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(ln, pad, y + idx * 16);
        }
      });
      y += fLines.length * 16 + 4;
    }

    return y + pad - 6;
  }

  function render(spec) {
    return new Promise((resolve, reject) => {
      try {
        const canvas = document.createElement('canvas');
        if (!canvas || typeof canvas.getContext !== 'function') return resolve(null);
        const W = 740, pad = 28, scale = 2;
        const mctx = canvas.getContext('2d');
        const H = drawPass(mctx, spec, W, pad, true);
        spec._h = H;
        canvas.width = W * scale;
        canvas.height = H * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        drawPass(ctx, spec, W, pad, false);
        canvas.toBlob(blob => resolve(blob), 'image/png');
      } catch (e) { reject(e); }
    });
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'ipopool-summary.png';
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 2000);
  }

  async function copyOrDownload(spec, filename, forceDownload = false) {
    if (!forceDownload && navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
      try {
        const blobPromise = render(spec);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
        return 'copied';
      } catch (e) { /* fall through to download */ }
    }
    const blob = await render(spec);
    if (!blob) return 'error';
    triggerDownload(blob, filename);
    return 'downloaded';
  }

  return { render, copyOrDownload };
})();

Object.assign(window, { AreaChart, BarChart, Donut, Sparkline, SummaryCardPng });
