/* ============================================================
   IPO Pool — Auth (Login)
   ============================================================ */

function Logo({ size = 28, color = 'var(--brand)', light = false }) {
  const gradId = useId();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
      <div style={{ width: size, height: size, flexShrink: 0 }}>
        <svg width={size} height={size} viewBox="0 0 192 192" fill="none">
          {!light && (
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="192" y2="192" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#109E56" />
                <stop offset="100%" stopColor="#076B39" />
              </linearGradient>
            </defs>
          )}
          <rect width="192" height="192" rx="44" fill={light ? 'rgba(255,255,255,.18)' : (color === 'var(--brand)' ? `url(#${gradId})` : color)} />
          <circle cx="96" cy="114" r="58" stroke="rgba(255,255,255,0.16)" strokeWidth="4.5" />
          {/* Rising profit trend & golden 4-point luck star */}
          <path d="M45 68 L77 49 L100 61 L133 36" stroke="#FFFFFF" strokeWidth="8.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M46 31.8 L48 38 L54.2 40 L48 42 L46 48.2 L44 42 L37.8 40 L44 38 Z" fill="#FEF08A" opacity="0.92" />
          <path d="M136 18.5 L140.1 30.9 L152.5 35 L140.1 39.1 L136 51.5 L131.9 39.1 L119.5 35 L131.9 30.9 Z" fill="#FCD34D" />
          <circle cx="136" cy="35" r="3.6" fill="#FEF9C3" />
          {/* Friends pooling together (left, right, center) */}
          <circle cx="50" cy="107" r="12.2" fill="#D4FBE4" />
          <path d="M30.5 142.5 C30.5 129 69.5 129 69.5 142.5 C69.5 145.5 67 147 64 147 L36 147 C33 147 30.5 145.5 30.5 142.5 Z" fill="#D4FBE4" />
          <circle cx="142" cy="107" r="12.2" fill="#D4FBE4" />
          <path d="M122.5 142.5 C122.5 129 161.5 129 161.5 142.5 C161.5 145.5 159 147 156 147 L128 147 C125 147 122.5 145.5 122.5 142.5 Z" fill="#D4FBE4" />
          <circle cx="96" cy="98" r="14.2" fill="#FFFFFF" />
          <path d="M72 144 C72 126.5 120 126.5 120 144 C120 147.2 117.5 149 114 149 L78 149 C74.5 149 72 147.2 72 144 Z" fill="#FFFFFF" />
          {/* Shared golden pool cradle */}
          <path d="M46 155.7 Q96 172 146 155.7" stroke="#FDE047" strokeWidth="6.2" strokeLinecap="round" />
        </svg>
      </div>
      <span style={{ fontSize: size * 0.62, fontWeight: 800, letterSpacing: '-.02em', color: light ? '#fff' : 'var(--ink)' }}>
        IPO<span style={{ color: light ? '#fff' : 'var(--brand)' }}>Pool</span>
      </span>
    </div>
  );
}

// One tappable option on the login chooser (Admin Login / Member Login).
function ChooserOption({ icon, title, subtitle, onClick, style }) {
  return (
    <button onClick={onClick} className="ui-chooser" style={style}>
      <div style={{ width: 40, height: 40, borderRadius: 'var(--r-sm)', background: 'var(--brand-tint)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
        <Icon name={icon} size={19} color="var(--brand)" />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--ink)' }}>{title}</div>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 1 }}>{subtitle}</div>
      </div>
      <Icon name="chevR" size={16} color="var(--ink-3)" style={{ flexShrink: 0 }} />
    </button>
  );
}

function LoginScreen({ onLogin, onMemberLogin }) {
  const [mode,     setMode]     = useState(null);   // null = chooser, 'admin' = email/password form
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');
  const [showPw,   setShowPw]   = useState(false);
  const [loading,  setLoading]  = useState(false);
  const [err,      setErr]      = useState('');

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const canSubmit  = validEmail && password.length >= 1 && !loading;

  const handleLogin = async () => {
    if (!canSubmit) { setErr('Enter your email and password.'); return; }
    setLoading(true);
    setErr('');
    try {
      const { data, error } = await window.sb.auth.signInWithPassword({ email, password });
      if (error) {
        setErr(
          error.message.includes('Invalid login credentials')
            ? 'Invalid email or password.'
            : error.message
        );
        setLoading(false);
      } else {
        await onLogin(data?.user?.id);   // loadDB() + set authed in app.jsx
      }
    } catch (e) {
      setErr('Connection error. Check your internet and try again.');
      setLoading(false);
    }
  };

  const inputWrap = {
    display: 'flex', alignItems: 'center', gap: 10,
    border: '1.5px solid var(--border-strong)',
    borderRadius: 'var(--r-md)', padding: '13px 15px',
    background: 'var(--surface)', transition: 'border-color .15s',
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', background: 'var(--bg)' }} className="login-grid">

      {/* Brand panel */}
      <div className="login-brand" style={{
        background: 'linear-gradient(160deg, #0B8A4B 0%, #086B3A 64%, #064d2a 100%)', color: '#fff',
        padding: '48px 52px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', width: 460, height: 460, borderRadius: '50%', background: 'rgba(255,255,255,.06)', top: -160, right: -120 }} />
        <div style={{ position: 'absolute', width: 320, height: 320, borderRadius: '50%', background: 'rgba(255,255,255,.05)', bottom: -120, left: -80 }} />
        <Logo light size={30} />
        <div style={{ position: 'relative' }}>
          <div style={{ fontSize: 38, fontWeight: 800, lineHeight: 1.12, letterSpacing: '-.02em' }}>
            Apply together.<br />Profit together.
          </div>
          <p style={{ fontSize: 16, lineHeight: 1.6, color: 'rgba(255,255,255,.82)', maxWidth: 380, marginTop: 18 }}>
            Pool PAN accounts across friends and family, apply for every SME &amp; Mainboard IPO,
            and split listing-day profits equally — tracked automatically.
          </p>
        </div>
      </div>

      {/* Form panel */}
      <div style={{ display: 'grid', placeItems: 'center', padding: '40px 24px' }}>
        <div style={{ width: '100%', maxWidth: 380 }}>
          <div className="login-mobile-logo" style={{ marginBottom: 28, display: 'none' }}><Logo size={28} /></div>

          {mode === null ? (
            <>
              <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-.02em', margin: '0 0 6px' }}>Welcome</h1>
              <p style={{ color: 'var(--ink-3)', fontSize: 14.5, margin: '0 0 26px' }}>Choose how you'd like to sign in.</p>

              <ChooserOption icon="shield" title="Admin Login" subtitle="Manage IPOs, allotments and the pool"
                onClick={() => setMode('admin')} />
              <ChooserOption icon="pan" title="Member Login" subtitle="Check your own PAN's profits"
                onClick={() => onMemberLogin ? onMemberLogin() : (window.location.hash = '#/me', window.location.reload())} style={{ marginTop: 12 }} />
            </>
          ) : (
            <>
              <button onClick={() => setMode(null)}
                style={{ border: 'none', background: 'none', padding: 0, marginBottom: 18, display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                <Icon name="chevL" size={14} /> Back
              </button>

              <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-.02em', margin: '0 0 6px' }}>Welcome back</h1>
              <p style={{ color: 'var(--ink-3)', fontSize: 14.5, margin: '0 0 26px' }}>Login with the email linked to your PAN pool.</p>

              <label style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-2)', display: 'block', marginBottom: 8 }}>Email address</label>
              <div style={{ ...inputWrap, borderColor: validEmail ? 'var(--brand)' : 'var(--border-strong)', marginBottom: 14 }}>
                <Icon name="mail" size={16} color="var(--ink-2)" style={{ flexShrink: 0 }} />
                <input value={email} onChange={e => { setEmail(e.target.value); setErr(''); }}
                  onKeyDown={e => e.key === 'Enter' && handleLogin()}
                  placeholder="you@example.com" type="email"
                  style={{ border: 'none', outline: 'none', fontSize: 15, fontWeight: 600, width: '100%', background: 'transparent', color: 'var(--ink)' }} />
              </div>

              <label style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-2)', display: 'block', marginBottom: 8 }}>Password</label>
              <div style={{ ...inputWrap, borderColor: password ? 'var(--brand)' : 'var(--border-strong)', marginBottom: err ? 10 : 22 }}>
                <Icon name="lock" size={16} color="var(--ink-2)" style={{ flexShrink: 0 }} />
                <input value={password} onChange={e => { setPassword(e.target.value); setErr(''); }}
                  onKeyDown={e => e.key === 'Enter' && handleLogin()}
                  placeholder="••••••••" type={showPw ? 'text' : 'password'}
                  style={{ border: 'none', outline: 'none', fontSize: 15, fontWeight: 600, width: '100%', background: 'transparent', color: 'var(--ink)' }} />
                <button onClick={() => setShowPw(v => !v)}
                  style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ink-3)', display: 'grid', placeItems: 'center' }}>
                  <Icon name={showPw ? 'eyeOff' : 'eye'} size={16} />
                </button>
              </div>

              {err && <div style={{ color: 'var(--loss)', fontSize: 13, fontWeight: 600, marginBottom: 12 }}>{err}</div>}

              <Button variant="primary" size="lg" full onClick={handleLogin} iconRight={loading ? undefined : 'chevR'}
                style={{ opacity: loading ? .7 : 1, pointerEvents: loading ? 'none' : 'auto' }}>
                {loading ? 'Signing in…' : 'Login'}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { LoginScreen, Logo });
