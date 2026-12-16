-- 033 — Member portal (#/me) enhancements:
--   1. Extend member_summary() to include:
--      * upi_id & phone (for the family head only) so members can verify their payout VPA
--      * open_ipos (Open / Upcoming IPOs not yet finalized, with how many of the
--        member's PANs have already applied) so members can apply directly from #/me
--      * payouts (latest 25 settlement records with Paid/Pending status & paid_date)
--        so members can reconcile bank/UPI payouts against IPO profits
--   2. member_change_pin_t(token, old_pin, new_pin): self-service PIN change for a
--      logged-in PAN, with the same 5-attempt / 15-minute lockout as login.
--   3. member_update_upi_t(token, upi_id): lets the family head (Self PAN) set or
--      update their payout UPI ID from #/me.
--   4. member_logout_all_t(token, keep_current): lets a member revoke all active
--      sessions (or all other devices) for their PAN.
--
-- Keeps the exact member_summary(text, numeric DEFAULT 2.5) signature so 028's
-- member_summary_t wrapper and 029's REVOKE remain intact.

CREATE OR REPLACE FUNCTION member_summary(p_login_pan text, p_idle_rate numeric DEFAULT 2.5)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id    uuid;
  v_login_pan    uuid;
  v_login_holder text;
  v_is_head      boolean;
  v_name         text;
  v_upi_id       text;
  v_phone        text;
  v_idle_rate    numeric;
  v_today_ist    date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_result       jsonb;
BEGIN
  SELECT pa.member_id, pa.id, pa.holder_name, (lower(btrim(pa.relation)) = 'self')
    INTO v_member_id, v_login_pan, v_login_holder, v_is_head
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(p_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_member_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT name, upi_id, phone INTO v_name, v_upi_id, v_phone FROM members WHERE id = v_member_id;

  IF p_idle_rate IS NULL THEN
    SELECT coalesce(idle_rate, 2.5) INTO v_idle_rate FROM pool_settings WHERE id = 1;
    v_idle_rate := coalesce(v_idle_rate, 2.5);
  ELSE
    v_idle_rate := p_idle_rate;
  END IF;

  WITH my_pans AS (
    SELECT id FROM pan_accounts
    WHERE status = 'Active'
      AND ((v_is_head AND member_id = v_member_id) OR (NOT v_is_head AND id = v_login_pan))
  ),
  my_apps AS (
    SELECT a.id AS app_id, a.ipo_id, al.status AS allot_status
    FROM applications a
    JOIN my_pans mp ON mp.id = a.pan_id
    LEFT JOIN allotments al ON al.application_id = a.id
  ),
  pf AS (
    SELECT ipo_id,
           sum(share)          AS profit,
           sum(paid_share)     AS paid,
           sum(pending_share)  AS pending,
           bool_or(is_paid)    AS any_paid,
           bool_or(is_pending) AS any_pending
    FROM (
      SELECT pp.ipo_id,
             s.amount AS share,
             CASE WHEN s.status = 'Paid'    THEN s.amount ELSE 0 END AS paid_share,
             CASE WHEN s.status = 'Pending' THEN s.amount ELSE 0 END AS pending_share,
             (s.status = 'Paid')    AS is_paid,
             (s.status = 'Pending') AS is_pending
      FROM settlements s
      JOIN profit_pools pp ON pp.id = s.pool_id
      WHERE v_is_head AND s.member_id = v_member_id
      UNION ALL
      SELECT pp.ipo_id,
             (sp.pool_share + sp.bonus_amount) AS share,
             CASE WHEN s.status = 'Paid'    THEN (sp.pool_share + sp.bonus_amount) ELSE 0 END AS paid_share,
             CASE WHEN s.status = 'Pending' THEN (sp.pool_share + sp.bonus_amount) ELSE 0 END AS pending_share,
             (s.status = 'Paid')    AS is_paid,
             (s.status = 'Pending') AS is_pending
      FROM settlement_pans sp
      JOIN pan_accounts pa ON pa.id = sp.pan_id
      JOIN profit_pools pp ON pp.id = sp.pool_id
      JOIN settlements s   ON s.pool_id = sp.pool_id AND s.category = sp.category AND s.member_id = pa.member_id
      WHERE NOT v_is_head AND sp.pan_id = v_login_pan
    ) q
    GROUP BY ipo_id
  ),
  per_ipo AS (
    SELECT ipo_id,
           sum(is_app)   AS applied,
           sum(is_allot) AS allotted,
           CASE
             WHEN bool_or(st = 'allotted')     THEN 'allotted'
             WHEN bool_or(st = 'not_allotted') THEN 'not_allotted'
             WHEN bool_or(is_app > 0)          THEN 'pending'
             ELSE '-' END                      AS allot_state
    FROM (
      SELECT ma.ipo_id,
             1 AS is_app,
             CASE WHEN ma.allot_status = 'allotted' THEN 1 ELSE 0 END AS is_allot,
             ma.allot_status AS st
      FROM my_apps ma
      UNION ALL
      SELECT pp.ipo_id, 0 AS is_app, 0 AS is_allot, NULL AS st
      FROM settlement_pans sp
      JOIN profit_pools pp ON pp.id = sp.pool_id
      WHERE sp.pan_id IN (SELECT id FROM my_pans)
    ) u
    GROUP BY ipo_id
  ),
  bonus AS (
    SELECT coalesce(sum(sp.bonus_amount), 0) AS total_bonus
    FROM settlement_pans sp
    WHERE sp.pan_id IN (SELECT id FROM my_pans)
  ),
  member_totals AS (
    SELECT m.id AS member_id, coalesce(sum(s.amount), 0) AS total_profit
    FROM members m
    LEFT JOIN settlements s ON s.member_id = m.id
    GROUP BY m.id
  ),
  ranked AS (
    SELECT member_id, total_profit, rank() OVER (ORDER BY total_profit DESC) AS rnk
    FROM member_totals
  ),
  pan_blocks AS (
    SELECT a.pan_id,
           CASE WHEN i.close_date IS NOT NULL THEN i.close_date ELSE i.open_date END AS block_date,
           (i.lot_value * coalesce(a.lots, 1))::numeric AS block_amt
    FROM applications a
    JOIN my_pans mp ON mp.id = a.pan_id
    JOIN ipos i ON i.id = a.ipo_id
    WHERE i.lot_value IS NOT NULL AND coalesce(i.close_date, i.open_date) IS NOT NULL
  ),
  principal_contrib AS (
    SELECT a.pan_id,
           CASE
             WHEN coalesce(i.list_date, i.allot_date) IS NOT NULL AND coalesce(i.list_date, i.allot_date) <= CURRENT_DATE
               THEN coalesce(i.list_date, i.allot_date)
             ELSE CURRENT_DATE
           END AS avail_date,
           (i.lot_value * coalesce(a.lots, 1))::numeric AS amount
    FROM applications a
    JOIN my_pans mp ON mp.id = a.pan_id
    JOIN ipos i ON i.id = a.ipo_id
    WHERE i.lot_value IS NOT NULL AND coalesce(i.close_date, i.open_date) IS NOT NULL
  ),
  profit_contrib AS (
    SELECT sp.pan_id,
           CASE WHEN s.status = 'Paid' THEN coalesce(s.paid_date, CURRENT_DATE) ELSE CURRENT_DATE END AS avail_date,
           (sp.pool_share + sp.bonus_amount)::numeric AS amount
    FROM settlement_pans sp
    JOIN pan_accounts pa ON pa.id = sp.pan_id
    JOIN settlements s ON s.pool_id = sp.pool_id AND s.category = sp.category AND s.member_id = pa.member_id
    WHERE sp.pan_id IN (SELECT id FROM my_pans)
  ),
  all_contrib AS (
    SELECT pan_id, avail_date, amount FROM principal_contrib
    UNION ALL
    SELECT pan_id, avail_date, amount FROM profit_contrib
  ),
  contrib_checkpoints AS (
    SELECT c.pan_id, c.avail_date, c.amount,
           CASE WHEN v_idle_rate <= 0 THEN c.avail_date
             ELSE coalesce(nb.block_date, CURRENT_DATE)
           END AS checkpoint_date
    FROM all_contrib c
    LEFT JOIN LATERAL (
      SELECT pb.block_date
      FROM pan_blocks pb
      WHERE v_idle_rate > 0 AND pb.pan_id = c.pan_id AND pb.block_date > c.avail_date
      ORDER BY pb.block_date ASC
      LIMIT 1
    ) nb ON true
  ),
  grown_contrib AS (
    SELECT pan_id, checkpoint_date,
           amount * CASE
             WHEN v_idle_rate <= 0 OR checkpoint_date <= avail_date THEN 1
             ELSE (1 + v_idle_rate / 100.0 * (checkpoint_date - avail_date) / 365.0)
           END AS grown_amount
    FROM contrib_checkpoints
  ),
  checkpoint_legs AS (
    SELECT checkpoint_date AS leg_date, round(SUM(grown_amount), 2) AS leg_amount
    FROM grown_contrib
    GROUP BY pan_id, checkpoint_date
  ),
  block_legs AS (
    SELECT block_date AS leg_date, -block_amt AS leg_amount FROM pan_blocks
  ),
  all_legs AS (
    SELECT leg_date, leg_amount FROM block_legs
    UNION ALL
    SELECT leg_date, leg_amount FROM checkpoint_legs
  ),
  payout_rows AS (
    SELECT s.id AS row_id,
           i.id AS ipo_id,
           i.name,
           coalesce(i.short_name, split_part(i.name, ' ', 1)) AS short,
           i.type,
           s.category,
           s.amount,
           coalesce(s.bonus_amount, 0) AS bonus,
           lower(s.status) AS status,
           s.paid_date,
           s.created_at
    FROM settlements s
    JOIN profit_pools pp ON pp.id = s.pool_id
    JOIN ipos i ON i.id = pp.ipo_id
    WHERE v_is_head AND s.member_id = v_member_id
    UNION ALL
    SELECT sp.id AS row_id,
           i.id AS ipo_id,
           i.name,
           coalesce(i.short_name, split_part(i.name, ' ', 1)) AS short,
           i.type,
           sp.category,
           (sp.pool_share + sp.bonus_amount) AS amount,
           sp.bonus_amount AS bonus,
           lower(s.status) AS status,
           s.paid_date,
           s.created_at
    FROM settlement_pans sp
    JOIN pan_accounts pa ON pa.id = sp.pan_id
    JOIN profit_pools pp ON pp.id = sp.pool_id
    JOIN ipos i ON i.id = pp.ipo_id
    JOIN settlements s ON s.pool_id = sp.pool_id AND s.category = sp.category AND s.member_id = pa.member_id
    WHERE NOT v_is_head AND sp.pan_id = v_login_pan
  ),
  open_ipo_rows AS (
    SELECT i.id,
           i.name,
           coalesce(i.short_name, split_part(i.name, ' ', 1)) AS short,
           i.type,
           -- Mirrors deriveIpoStatus() in src/db.js: ipos.status defaults to
           -- 'Upcoming' in the DB and is rarely updated, so live status must
           -- be derived from pool/allotment activity and calendar dates first.
           CASE
             WHEN EXISTS (SELECT 1 FROM profit_pools pp WHERE pp.ipo_id = i.id) THEN 'Listed'
             WHEN EXISTS (
               SELECT 1 FROM applications a
               JOIN allotments al ON al.application_id = a.id
               WHERE a.ipo_id = i.id AND al.status IN ('allotted', 'not_allotted')
             ) THEN 'Listed'
             WHEN i.list_date IS NOT NULL AND v_today_ist >= i.list_date THEN 'Listed'
             WHEN i.close_date IS NOT NULL AND v_today_ist > i.close_date THEN 'Closed'
             WHEN i.open_date IS NOT NULL AND v_today_ist >= i.open_date THEN 'Open'
             WHEN i.open_date IS NULL AND i.close_date IS NOT NULL AND v_today_ist <= i.close_date THEN 'Open'
             WHEN i.open_date IS NOT NULL AND v_today_ist < i.open_date THEN 'Upcoming'
             ELSE coalesce(i.status, 'Upcoming')
           END AS live_status,
           i.band_low,
           i.band_high,
           i.lot_size,
           i.lot_value,
           i.open_date,
           i.close_date,
           (SELECT count(*) FROM my_apps ma WHERE ma.ipo_id = i.id) AS my_applied,
           (SELECT count(*) FROM my_pans) AS total_pans
    FROM ipos i
  ),
  active_open_ipos AS (
    SELECT *,
           (live_status = 'Open') AS can_apply
    FROM open_ipo_rows
    WHERE live_status IN ('Open', 'Upcoming')
    ORDER BY CASE WHEN live_status = 'Open' THEN 0 ELSE 1 END,
             close_date ASC NULLS LAST,
             open_date ASC NULLS LAST
    LIMIT 12
  )
  SELECT jsonb_build_object(
    'name',           v_name,
    'login_holder',   v_login_holder,
    'scope',          CASE WHEN v_is_head THEN 'family' ELSE 'pan' END,
    'is_head',        v_is_head,
    'upi_id',         CASE WHEN v_is_head THEN v_upi_id ELSE NULL END,
    'phone',          CASE WHEN v_is_head THEN v_phone ELSE NULL END,
    'pans_applied',   (SELECT count(*) FROM my_apps),
    'allotments',     (SELECT count(*) FROM my_apps WHERE allot_status = 'allotted'),
    'ipos_applied',   (SELECT count(DISTINCT ipo_id) FROM my_apps),
    'paid_profit',    coalesce((SELECT sum(paid)    FROM pf), 0),
    'pending_profit', coalesce((SELECT sum(pending) FROM pf), 0),
    'total_profit',   coalesce((SELECT sum(profit)  FROM pf), 0),
    'total_bonus',    (SELECT total_bonus FROM bonus),
    'rank',           (SELECT rnk FROM ranked WHERE member_id = v_member_id),
    'total_members',  (SELECT count(*) FROM ranked),
    'cashflows', coalesce((
      SELECT jsonb_agg(jsonb_build_object('date', leg_date, 'amount', leg_amount))
      FROM all_legs
      WHERE leg_date IS NOT NULL AND leg_amount IS NOT NULL AND leg_amount <> 0
    ), '[]'::jsonb),
    'open_ipos', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',         oi.id,
        'name',       oi.name,
        'short',      oi.short,
        'type',       oi.type,
        'status',     oi.live_status,
        'band_low',   oi.band_low,
        'band_high',  oi.band_high,
        'lot_size',   oi.lot_size,
        'lot_value',  oi.lot_value,
        'open_date',  oi.open_date,
        'close_date', oi.close_date,
        'can_apply',  oi.can_apply,
        'my_applied', oi.my_applied,
        'total_pans', oi.total_pans
      ))
      FROM active_open_ipos oi
    ), '[]'::jsonb),
    'payouts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',        pr.row_id,
        'ipo_id',    pr.ipo_id,
        'name',      pr.name,
        'short',     pr.short,
        'type',      pr.type,
        'category',  pr.category,
        'amount',    pr.amount,
        'bonus',     pr.bonus,
        'status',    pr.status,
        'paid_date', pr.paid_date
      ) ORDER BY CASE WHEN pr.status = 'pending' THEN 0 ELSE 1 END,
                 coalesce(pr.paid_date, pr.created_at::date) DESC,
                 pr.created_at DESC)
      FROM (
        SELECT * FROM payout_rows
        ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END,
                 coalesce(paid_date, created_at::date) DESC,
                 created_at DESC
        LIMIT 25
      ) pr
    ), '[]'::jsonb),
    'ipos', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'ipo_id',     i.id,
        'name',       i.name,
        'short',      coalesce(i.short_name, split_part(i.name, ' ', 1)),
        'type',       i.type,
        'status',     i.status,
        'applied',    pi.applied,
        'allotted',   pi.allotted,
        'allot_state', pi.allot_state,
        'profit',     coalesce(ms.profit, 0),
        'settle_status', CASE
            WHEN ms.any_paid AND NOT coalesce(ms.any_pending, false) THEN 'paid'
            WHEN ms.any_paid AND ms.any_pending                      THEN 'partly'
            WHEN ms.any_pending                                      THEN 'pending'
            WHEN pi.allotted > 0                                     THEN 'awaiting'
            ELSE '-' END
      ) ORDER BY i.list_date DESC NULLS LAST, i.open_date DESC NULLS LAST)
      FROM per_ipo pi
      JOIN ipos i ON i.id = pi.ipo_id
      LEFT JOIN pf ms ON ms.ipo_id = pi.ipo_id
    ), '[]'::jsonb),
    'pans', CASE WHEN v_is_head THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'pan_id',     pa.id,
               'holder',     pa.holder_name,
               'relation',   pa.relation,
               'pool_share', coalesce(t.pool_share, 0),
               'bonus',      coalesce(t.bonus, 0),
               'total',      coalesce(t.pool_share, 0) + coalesce(t.bonus, 0)
             ) ORDER BY (coalesce(t.pool_share, 0) + coalesce(t.bonus, 0)) DESC), '[]'::jsonb)
      FROM pan_accounts pa
      LEFT JOIN (
        SELECT sp.pan_id, sum(sp.pool_share) AS pool_share, sum(sp.bonus_amount) AS bonus
        FROM settlement_pans sp
        WHERE sp.pan_id IN (SELECT id FROM my_pans)
        GROUP BY sp.pan_id
      ) t ON t.pan_id = pa.id
      WHERE pa.member_id = v_member_id AND pa.status = 'Active'
    ) ELSE NULL END
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- Self-service PIN change: checks current PIN (with the same 5-attempt /
-- 15-minute lockout as login) and stores the new 4-6 digit PIN as a bcrypt hash.
CREATE OR REPLACE FUNCTION member_change_pin(p_login_pan text, p_old_pin text, p_new_pin text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_pan  pan_accounts%ROWTYPE;
  v_pin  member_pins%ROWTYPE;
  v_left integer;
BEGIN
  IF p_new_pin IS NULL OR p_new_pin !~ '^[0-9]{4,6}$' THEN
    RAISE EXCEPTION 'New PIN must be 4 to 6 digits';
  END IF;
  SELECT * INTO v_pan FROM pan_accounts
    WHERE upper(pan) = upper(btrim(coalesce(p_login_pan, ''))) AND status = 'Active'
    LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAN not recognised';
  END IF;

  SELECT * INTO v_pin FROM member_pins WHERE pan_id = v_pan.id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO member_pins (pan_id, pin_hash)
      VALUES (v_pan.id, crypt(p_new_pin, gen_salt('bf', 10)))
      ON CONFLICT (pan_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, failed_attempts = 0, locked_until = NULL, updated_at = now();
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  IF v_pin.locked_until IS NOT NULL AND v_pin.locked_until > now() THEN
    RETURN jsonb_build_object('status', 'locked',
      'retry_seconds', ceil(extract(epoch FROM (v_pin.locked_until - now())))::int);
  END IF;

  IF p_old_pin IS NULL OR v_pin.pin_hash <> crypt(p_old_pin, v_pin.pin_hash) THEN
    v_left := 5 - (v_pin.failed_attempts + 1);
    IF v_left <= 0 THEN
      UPDATE member_pins SET failed_attempts = 0, locked_until = now() + interval '15 minutes' WHERE pan_id = v_pan.id;
      RETURN jsonb_build_object('status', 'locked', 'retry_seconds', 900);
    END IF;
    UPDATE member_pins SET failed_attempts = failed_attempts + 1 WHERE pan_id = v_pan.id;
    RETURN jsonb_build_object('status', 'wrong_pin', 'attempts_left', v_left);
  END IF;

  UPDATE member_pins
    SET pin_hash = crypt(p_new_pin, gen_salt('bf', 10)),
        failed_attempts = 0,
        locked_until = NULL,
        updated_at = now()
    WHERE pan_id = v_pan.id;

  RETURN jsonb_build_object('status', 'ok');
END;
$$;

CREATE OR REPLACE FUNCTION member_change_pin_t(p_token text, p_old_pin text, p_new_pin text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  RETURN member_change_pin(_member_session_pan(p_token), p_old_pin, p_new_pin);
END;
$$;

-- Self-service payout UPI ID update (family head / Self PAN only).
CREATE OR REPLACE FUNCTION member_update_upi(p_login_pan text, p_upi_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id uuid;
  v_is_head   boolean;
  v_upi       text;
BEGIN
  SELECT pa.member_id, (lower(btrim(pa.relation)) = 'self')
    INTO v_member_id, v_is_head
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(p_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_member_id IS NULL THEN
    RAISE EXCEPTION 'PAN not recognised';
  END IF;
  IF NOT v_is_head THEN
    RAISE EXCEPTION 'Only the primary (Self) PAN can update the payout UPI ID';
  END IF;

  v_upi := nullif(btrim(coalesce(p_upi_id, '')), '');
  IF v_upi IS NOT NULL AND v_upi !~ '^[A-Za-z0-9.\-_]{2,256}@[A-Za-z0-9.\-_]{2,64}$' THEN
    RAISE EXCEPTION 'Enter a valid UPI ID (e.g. name@okicici)';
  END IF;

  UPDATE members SET upi_id = v_upi WHERE id = v_member_id;
  RETURN jsonb_build_object('ok', true, 'upi_id', v_upi);
END;
$$;

CREATE OR REPLACE FUNCTION member_update_upi_t(p_token text, p_upi_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  RETURN member_update_upi(_member_session_pan(p_token), p_upi_id);
END;
$$;

-- Revoke all sessions (or all other devices when p_keep_current = true) for the
-- PAN owning p_token.
CREATE OR REPLACE FUNCTION member_logout_all_t(p_token text, p_keep_current boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_pan  text := _member_session_pan(p_token);
  v_hash text := encode(digest(p_token, 'sha256'), 'hex');
  v_cnt  int := 0;
BEGIN
  DELETE FROM member_sessions s
    USING pan_accounts pa
    WHERE pa.id = s.pan_id
      AND upper(pa.pan) = upper(v_pan)
      AND (NOT coalesce(p_keep_current, false) OR s.token_hash <> v_hash);
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'revoked', v_cnt);
END;
$$;

REVOKE ALL ON FUNCTION member_change_pin(text, text, text) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION member_update_upi(text, text)       FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION member_change_pin_t(text, text, text) FROM public;
REVOKE ALL ON FUNCTION member_update_upi_t(text, text)       FROM public;
REVOKE ALL ON FUNCTION member_logout_all_t(text, boolean)    FROM public;

GRANT EXECUTE ON FUNCTION member_change_pin_t(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION member_update_upi_t(text, text)       TO anon, authenticated;
GRANT EXECUTE ON FUNCTION member_logout_all_t(text, boolean)    TO anon, authenticated;
