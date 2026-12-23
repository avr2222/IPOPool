-- 036 — Richer member portal (/me) insights:
--   * solo_profit: apples-to-apples solo profit across finalized pools (for
--     "Pooling gained you +₹X" vs going solo on own allotments).
--   * blocked_capital & blocked_ipos: live ASBA capital currently tied up in
--     Open/Closed pending applications.
--   * next_rank_gap: rupee distance to the next rank up (anonymous; 0/null at #1).
--   * cat_split: payout totals by application category (bHNI / sHNI / Retail / SME).
--   * ipos[]: add live_status, date, allot_date, list_date, close_date, paid,
--     and bonus so the client can power FY filters, Awaiting Results, and the
--     Monthly Profit Trend chart without extra round-trips.
--   * pans[]: add applied & allotted counts per family PAN so the Individual
--     Profit table explains each PAN's contribution cleanly.
--   * payouts[]: increase cap from 25 to 100 so prior Financial Year payouts remain
--     inspectable on #/me.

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
  v_set_stcg     numeric;
  v_set_brok     numeric;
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

  SELECT coalesce(idle_rate, 2.5), coalesce(stcg_rate, 20), coalesce(brokerage, 0)
    INTO v_idle_rate, v_set_stcg, v_set_brok
    FROM pool_settings WHERE id = 1;
  v_set_stcg := coalesce(v_set_stcg, 20);
  v_set_brok := coalesce(v_set_brok, 0);
  IF p_idle_rate IS NOT NULL THEN
    v_idle_rate := p_idle_rate;
  ELSE
    v_idle_rate := coalesce(v_idle_rate, 2.5);
  END IF;

  WITH my_pans AS (
    SELECT id FROM pan_accounts
    WHERE status = 'Active'
      AND ((v_is_head AND member_id = v_member_id) OR (NOT v_is_head AND id = v_login_pan))
  ),
  my_apps AS (
    SELECT a.id AS app_id, a.ipo_id, a.pan_id, a.category, coalesce(a.lots, 1) AS lots,
           coalesce(al.status, 'pending') AS allot_status, al.gain
    FROM applications a
    JOIN my_pans mp ON mp.id = a.pan_id
    LEFT JOIN allotments al ON al.application_id = a.id
  ),
  pf AS (
    SELECT ipo_id,
           sum(share)          AS profit,
           sum(paid_share)     AS paid,
           sum(pending_share)  AS pending,
           sum(bonus_amt)      AS bonus_amt,
           bool_or(is_paid)    AS any_paid,
           bool_or(is_pending) AS any_pending
    FROM (
      SELECT pp.ipo_id,
             s.amount AS share,
             CASE WHEN s.status = 'Paid'    THEN s.amount ELSE 0 END AS paid_share,
             CASE WHEN s.status = 'Pending' THEN s.amount ELSE 0 END AS pending_share,
             coalesce(s.bonus_amount, 0) AS bonus_amt,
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
             sp.bonus_amount AS bonus_amt,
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
  -- Solo profit across finalized pools (mirrors PoolMath.panSolo without pooling)
  finalized_allots AS (
    SELECT a.ipo_id,
           a.pan_id,
           a.category,
           coalesce(al.gain, 0)::numeric AS gain,
           coalesce(pp.stcg_rate, v_set_stcg)::numeric AS stcg_rate,
           coalesce(pp.brokerage, v_set_brok)::numeric AS ipo_brok,
           count(*) OVER (PARTITION BY a.ipo_id, a.category) AS cat_allot_cnt,
           count(*) OVER (PARTITION BY a.ipo_id) AS ipo_allot_cnt
    FROM applications a
    JOIN allotments al ON al.application_id = a.id AND al.status = 'allotted'
    JOIN profit_pools pp ON pp.ipo_id = a.ipo_id
    WHERE EXISTS (SELECT 1 FROM settlements s WHERE s.pool_id = pp.id)
  ),
  solo_calc AS (
    SELECT coalesce(sum(
      round(
        fa.gain
        - CASE WHEN fa.gain > 0 THEN fa.gain * fa.stcg_rate / 100.0 ELSE 0 END
        - (fa.ipo_brok / nullif(fa.ipo_allot_cnt, 0))
      )
    ), 0) AS solo_profit
    FROM finalized_allots fa
    WHERE fa.pan_id IN (SELECT id FROM my_pans)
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
  cat_split_rows AS (
    SELECT category, sum(amt) AS profit, sum(bns) AS bonus
    FROM (
      SELECT s.category, s.amount AS amt, coalesce(s.bonus_amount, 0) AS bns
      FROM settlements s
      WHERE v_is_head AND s.member_id = v_member_id
      UNION ALL
      SELECT sp.category, (sp.pool_share + sp.bonus_amount) AS amt, sp.bonus_amount AS bns
      FROM settlement_pans sp
      WHERE NOT v_is_head AND sp.pan_id = v_login_pan
    ) cs
    GROUP BY category
    ORDER BY sum(amt) DESC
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
           i.allot_date,
           i.list_date,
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
  ),
  blocked_asba AS (
    SELECT coalesce(sum(coalesce(oir.lot_value, round(oir.lot_size * oir.band_high), 0) * ma.lots), 0) AS blocked_amt,
           count(DISTINCT ma.ipo_id)::int AS blocked_ipos
    FROM my_apps ma
    JOIN open_ipo_rows oir ON oir.id = ma.ipo_id
    WHERE ma.allot_status = 'pending'
      AND (oir.live_status IN ('Open', 'Closed') OR (oir.list_date IS NOT NULL AND oir.list_date >= v_today_ist))
  ),
  pan_app_stats AS (
    SELECT ma.pan_id,
           count(*)::int AS applied,
           count(*) FILTER (WHERE ma.allot_status = 'allotted')::int AS allotted
    FROM my_apps ma
    GROUP BY ma.pan_id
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
    'solo_profit',    (SELECT solo_profit FROM solo_calc),
    'blocked_capital', (SELECT blocked_amt FROM blocked_asba),
    'blocked_ipos',    (SELECT blocked_ipos FROM blocked_asba),
    'rank',           (SELECT rnk FROM ranked WHERE member_id = v_member_id),
    'total_members',  (SELECT count(*) FROM ranked),
    'next_rank_gap',  (SELECT min(r2.total_profit - r1.total_profit) FROM ranked r1 JOIN ranked r2 ON r2.total_profit > r1.total_profit WHERE r1.member_id = v_member_id),
    'cat_split', coalesce((
      SELECT jsonb_agg(jsonb_build_object('category', category, 'profit', profit, 'bonus', bonus) ORDER BY profit DESC)
      FROM cat_split_rows WHERE profit <> 0 OR bonus <> 0
    ), '[]'::jsonb),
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
        LIMIT 100
      ) pr
    ), '[]'::jsonb),
    'ipos', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'ipo_id',     i.id,
        'name',       i.name,
        'short',      coalesce(i.short_name, split_part(i.name, ' ', 1)),
        'type',       i.type,
        'status',     i.status,
        'live_status', oir.live_status,
        'date',       coalesce(i.list_date, i.allot_date, i.close_date, i.open_date),
        'close_date', i.close_date,
        'allot_date', i.allot_date,
        'list_date',  i.list_date,
        'applied',    pi.applied,
        'allotted',   pi.allotted,
        'allot_state', pi.allot_state,
        'profit',     coalesce(ms.profit, 0),
        'paid',       coalesce(ms.paid, 0),
        'bonus',      coalesce(ms.bonus_amt, 0),
        'settle_status', CASE
            WHEN ms.any_paid AND NOT coalesce(ms.any_pending, false) THEN 'paid'
            WHEN ms.any_paid AND ms.any_pending                      THEN 'partly'
            WHEN ms.any_pending                                      THEN 'pending'
            WHEN pi.allotted > 0                                     THEN 'awaiting'
            ELSE '-' END
      ) ORDER BY i.list_date DESC NULLS LAST, i.open_date DESC NULLS LAST)
      FROM per_ipo pi
      JOIN ipos i ON i.id = pi.ipo_id
      JOIN open_ipo_rows oir ON oir.id = i.id
      LEFT JOIN pf ms ON ms.ipo_id = pi.ipo_id
    ), '[]'::jsonb),
    'pans', CASE WHEN v_is_head THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'pan_id',     pa.id,
               'holder',     pa.holder_name,
               'relation',   pa.relation,
               'applied',    coalesce(pas.applied, 0),
               'allotted',   coalesce(pas.allotted, 0),
               'pool_share', coalesce(t.pool_share, 0),
               'bonus',      coalesce(t.bonus, 0),
               'total',      coalesce(t.pool_share, 0) + coalesce(t.bonus, 0)
             ) ORDER BY (coalesce(t.pool_share, 0) + coalesce(t.bonus, 0)) DESC), '[]'::jsonb)
      FROM pan_accounts pa
      LEFT JOIN pan_app_stats pas ON pas.pan_id = pa.id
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
