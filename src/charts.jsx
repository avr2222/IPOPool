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

Object.assign(window, { AreaChart, BarChart, Donut, Sparkline });
