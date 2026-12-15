-- 031 — Performance indexes and query optimizations for member_summary.
--
-- 1. Covering index on settlements(member_id, amount) for fast member_totals
--    rank aggregation without scanning heap rows.
-- 2. Index on settlement_pans(pan_id) so per-PAN lookups don't scan the full
--    settlement_pans table (its unique constraint leads with pool_id).
-- 3. Replace the correlated MIN() subquery in contrib_checkpoints with a
--    LATERAL (ORDER BY block_date LIMIT 1) lookup, and fall back to
--    pool_settings.idle_rate when p_idle_rate is NULL so callers don't need a
--    blocking pre-flight query just to read idle_rate.
--
-- Keeps the exact member_summary(text, numeric DEFAULT 2.5) signature so 028's
-- member_summary_t wrapper and 029's REVOKE remain intact.

CREATE INDEX IF NOT EXISTS settlements_member_amount_idx
  ON settlements (member_id, amount);

CREATE INDEX IF NOT EXISTS settlement_pans_pan_id_idx
  ON settlement_pans (pan_id);

CREATE OR REPLACE FUNCTION member_summary(p_login_pan text, p_idle_rate numeric DEFAULT 2.5)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id    uuid;
  v_login_pan    uuid;
  v_login_holder text;
  v_is_head      boolean;
  v_name         text;
  v_idle_rate    numeric;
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
  SELECT name INTO v_name FROM members WHERE id = v_member_id;

  IF p_idle_rate IS NULL THEN
    SELECT coalesce(idle_rate, 2.5) INTO v_idle_rate FROM pool_settings WHERE id = 1;
    v_idle_rate := coalesce(v_idle_rate, 2.5);
  ELSE
    v_idle_rate := p_idle_rate;
  END IF;

  WITH my_pans AS (
    SELECT id FROM pan_accounts
    WHERE (v_is_head AND member_id = v_member_id) OR (NOT v_is_head AND id = v_login_pan)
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
  )
  SELECT jsonb_build_object(
    'name',           v_name,
    'login_holder',   v_login_holder,
    'scope',          CASE WHEN v_is_head THEN 'family' ELSE 'pan' END,
    'is_head',        v_is_head,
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
