-- 032 — Per-IPO drill-down RPC for the member portal.
--
-- Lets a logged-in member tap any IPO in "Your IPOs" / "Your applications"
-- to see:
--   * each of their PANs' status (pending/applied, allotted + shares, not allotted),
--   * whether the application was group-funded (and how it split),
--   * any slices earned "Through funding" another member's application,
--   * individual pool share, allotted-PAN bonus, and total per source.
--
-- Strictly scoped to my_pans (family PANs for head, login PAN only for
-- sub-member). Never returns unmasked PANs of other members or unrelated apps.

-- Ensure optional columns from earlier feature migrations exist so this
-- function never fails with 42703 (missing field on v_pool / v_ipo / pan_accounts).
ALTER TABLE allotments   ADD COLUMN IF NOT EXISTS sell_price NUMERIC;
ALTER TABLE profit_pools ADD COLUMN IF NOT EXISTS stcg_rate  NUMERIC;
ALTER TABLE profit_pools ADD COLUMN IF NOT EXISTS brokerage  NUMERIC;
ALTER TABLE profit_pools ADD COLUMN IF NOT EXISTS bonus_rate NUMERIC;
ALTER TABLE pan_accounts ADD COLUMN IF NOT EXISTS lot_split_opt_out BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ipos         ADD COLUMN IF NOT EXISTS retail_lots INTEGER;
ALTER TABLE ipos         ADD COLUMN IF NOT EXISTS shni_lots   INTEGER;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS funding_mode TEXT;
CREATE TABLE IF NOT EXISTS application_contributors (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  member_id      UUID NOT NULL REFERENCES members(id)      ON DELETE CASCADE,
  pan_id         UUID REFERENCES pan_accounts(id)          ON DELETE CASCADE,
  amount         NUMERIC,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE application_contributors ADD COLUMN IF NOT EXISTS pan_id UUID REFERENCES pan_accounts(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION member_ipo_detail(p_login_pan text, p_ipo_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id    uuid;
  v_login_pan    uuid;
  v_is_head      boolean;
  v_ipo          ipos%ROWTYPE;
  v_pool         profit_pools%ROWTYPE;
  v_has_pool     boolean := false;
  v_finalized    boolean := false;
  v_stcg         numeric;
  v_brok         numeric;
  v_bonus        numeric;
  v_set_stcg     numeric;
  v_set_brok     numeric;
  v_set_bonus    numeric;
  v_result       jsonb;
BEGIN
  SELECT pa.member_id, pa.id, (lower(btrim(pa.relation)) = 'self')
    INTO v_member_id, v_login_pan, v_is_head
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(p_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_member_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_ipo FROM ipos WHERE id = p_ipo_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_pool FROM profit_pools WHERE ipo_id = p_ipo_id LIMIT 1;
  v_has_pool := FOUND;
  IF v_has_pool THEN
    SELECT EXISTS (SELECT 1 FROM settlements s WHERE s.pool_id = v_pool.id) INTO v_finalized;
  END IF;

  SELECT stcg_rate, brokerage, bonus_rate
    INTO v_set_stcg, v_set_brok, v_set_bonus
    FROM pool_settings WHERE id = 1;

  v_stcg  := coalesce(CASE WHEN v_has_pool THEN v_pool.stcg_rate  ELSE NULL END, v_set_stcg,  20);
  v_brok  := coalesce(CASE WHEN v_has_pool THEN v_pool.brokerage  ELSE NULL END, v_set_brok,  0);
  v_bonus := coalesce(CASE WHEN v_has_pool THEN v_pool.bonus_rate ELSE NULL END, v_set_bonus, 0);

  WITH my_pans AS (
    SELECT id FROM pan_accounts
    WHERE (v_is_head AND member_id = v_member_id) OR (NOT v_is_head AND id = v_login_pan)
  ),
  ipo_apps AS (
    SELECT a.id AS app_id,
           al.id AS allot_id,
           a.pan_id,
           pa.member_id AS holder_member_id,
           pa.holder_name,
           pa.relation,
           pa.pan,
           coalesce(pa.lot_split_opt_out, false) AS lot_opt_out,
           a.category,
           coalesce(a.lots, 1) AS lots,
           a.funding_mode,
           coalesce(al.status, 'pending') AS allot_status,
           coalesce(al.shares, 0) AS shares,
           al.sell_price,
           coalesce(al.gain, 0) AS gain
    FROM applications a
    JOIN pan_accounts pa ON pa.id = a.pan_id
    LEFT JOIN allotments al ON al.application_id = a.id
    WHERE a.ipo_id = p_ipo_id
  ),
  cat_gross AS (
    SELECT category,
           sum(CASE WHEN allot_status = 'allotted' THEN gain ELSE 0 END)::numeric AS gross,
           count(*)::int AS total_cnt
    FROM ipo_apps
    GROUP BY category
  ),
  brok_basis AS (
    SELECT category, gross,
           EXISTS (SELECT 1 FROM cat_gross g2 WHERE g2.gross > 0) AS any_pos
    FROM cat_gross
  ),
  brok_elig AS (
    SELECT category, greatest(0, gross) AS w,
           row_number() OVER (ORDER BY category) AS rn,
           count(*) OVER () AS cnt,
           sum(greatest(0, gross)) OVER () AS sum_w
    FROM brok_basis
    WHERE (NOT any_pos) OR gross > 0
  ),
  brok_raw AS (
    SELECT category, rn, cnt,
           CASE
             WHEN sum_w > 0 THEN round(v_brok * w / nullif(sum_w, 0))
             ELSE floor(v_brok / greatest(cnt, 1))
           END AS raw_share
    FROM brok_elig
  ),
  cat_brok AS (
    SELECT cg.category,
           coalesce(
             CASE
               WHEN br.rn = br.cnt THEN v_brok - coalesce((SELECT sum(r2.raw_share) FROM brok_raw r2 WHERE r2.rn < br.cnt), 0)
               ELSE br.raw_share
             END,
             0
           )::numeric AS brok_amt
    FROM cat_gross cg
    LEFT JOIN brok_raw br ON br.category = cg.category
  ),
  cat_math AS (
    SELECT cg.category,
           cg.gross,
           cg.total_cnt,
           cb.brok_amt,
           CASE WHEN cg.gross > 0 THEN round(cg.gross * v_stcg / 100.0) ELSE 0 END AS stcg_amt,
           (cg.gross - CASE WHEN cg.gross > 0 THEN round(cg.gross * v_stcg / 100.0) ELSE 0 END) AS after_tax,
           CASE
             WHEN v_bonus > 0 AND (cg.gross - CASE WHEN cg.gross > 0 THEN round(cg.gross * v_stcg / 100.0) ELSE 0 END) > 0
               THEN round((cg.gross - CASE WHEN cg.gross > 0 THEN round(cg.gross * v_stcg / 100.0) ELSE 0 END) * v_bonus / 100.0)
             ELSE 0
           END AS bonus_total
    FROM cat_gross cg
    JOIN cat_brok cb ON cb.category = cg.category
  ),
  cat_net AS (
    SELECT category, gross, total_cnt, brok_amt, stcg_amt, after_tax, bonus_total,
           (after_tax - bonus_total - brok_amt) AS net,
           CASE WHEN total_cnt > 0 THEN floor((after_tax - bonus_total - brok_amt) / nullif(total_cnt, 0)) ELSE 0 END AS per_pan,
           (after_tax - bonus_total - brok_amt) - (CASE WHEN total_cnt > 0 THEN floor((after_tax - bonus_total - brok_amt) / nullif(total_cnt, 0)) ELSE 0 END) * total_cnt AS rem
    FROM cat_math
  ),
  -- Per-PAN personal bonus (PoolMath.panBonuses)
  bonus_elig AS (
    SELECT ia.app_id, ia.category, ia.gain, cn.bonus_total,
           sum(ia.gain) OVER (PARTITION BY ia.category) AS pos_gross,
           row_number() OVER (PARTITION BY ia.category ORDER BY coalesce(ia.allot_id, ia.app_id)::text ASC) AS rn,
           count(*) OVER (PARTITION BY ia.category) AS cnt
    FROM ipo_apps ia
    JOIN cat_net cn ON cn.category = ia.category
    WHERE ia.allot_status = 'allotted' AND ia.gain > 0 AND cn.bonus_total > 0 AND cn.gross > 0
  ),
  bonus_raw AS (
    SELECT app_id, category, bonus_total, rn, cnt,
           round(bonus_total * gain / nullif(pos_gross, 0)) AS raw_b
    FROM bonus_elig
    WHERE pos_gross > 0
  ),
  app_bonus AS (
    SELECT br.app_id,
           CASE
             WHEN br.rn = br.cnt THEN br.bonus_total - coalesce((SELECT sum(b2.raw_b) FROM bonus_raw b2 WHERE b2.category = br.category AND b2.rn < br.cnt), 0)
             ELSE br.raw_b
           END AS bonus_amt
    FROM bonus_raw br
  ),
  -- Mainboard equal per-category split
  mb_pool AS (
    SELECT ia.app_id,
           (cn.per_pan + CASE WHEN row_number() OVER (PARTITION BY ia.category ORDER BY coalesce(ia.allot_id, ia.app_id)::text ASC) <= cn.rem THEN 1 ELSE 0 END) AS pool_share
    FROM ipo_apps ia
    JOIN cat_net cn ON cn.category = ia.category
    WHERE v_ipo.type <> 'SME'
  ),
  -- SME combined lot-cap split
  sme_caps AS (
    SELECT 'Retail'::text AS category, coalesce(nullif(v_ipo.retail_lots, 0), (SELECT min(lots) FROM ipo_apps WHERE category = 'Retail'), 1) AS cap
    UNION ALL
    SELECT 'sHNI'::text, coalesce(nullif(v_ipo.shni_lots, 0), (SELECT min(lots) FROM ipo_apps WHERE category = 'sHNI'), 1)
    UNION ALL
    SELECT 'bHNI'::text, NULL::int
    UNION ALL
    SELECT 'SME'::text, 1
  ),
  sme_opted_in AS (
    SELECT ia.app_id, ia.allot_id, ia.lots
    FROM ipo_apps ia
    WHERE v_ipo.type = 'SME' AND ia.category IN ('Retail', 'SME', 'sHNI', 'bHNI') AND NOT ia.lot_opt_out
  ),
  sme_opted_out_carve AS (
    SELECT cn.category,
           coalesce(sum(floor(cn.net / nullif(cn.total_cnt, 0))), 0)::numeric AS carved
    FROM cat_net cn
    JOIN ipo_apps ia ON ia.category = cn.category
    WHERE v_ipo.type = 'SME' AND cn.net > 0 AND ia.lot_opt_out
    GROUP BY cn.category
  ),
  sme_cat_rem AS (
    SELECT cn.category,
           (cn.net - coalesce(oc.carved, 0))::numeric AS remaining,
           coalesce(sum(CASE WHEN sc.cap IS NULL THEN oi.lots ELSE least(oi.lots, sc.cap) END), 0)::numeric AS total_w
    FROM cat_net cn
    JOIN sme_caps sc ON sc.category = cn.category
    LEFT JOIN sme_opted_out_carve oc ON oc.category = cn.category
    LEFT JOIN sme_opted_in oi ON true
    WHERE v_ipo.type = 'SME' AND cn.net > 0
    GROUP BY cn.category, cn.net, oc.carved, sc.cap
  ),
  sme_in_base AS (
    SELECT cr.category,
           oi.app_id,
           cr.remaining,
           floor(cr.remaining * (CASE WHEN sc.cap IS NULL THEN oi.lots ELSE least(oi.lots, sc.cap) END) / nullif(cr.total_w, 0))::numeric AS base_part,
           row_number() OVER (PARTITION BY cr.category ORDER BY coalesce(oi.allot_id, oi.app_id)::text ASC) AS rn
    FROM sme_cat_rem cr
    JOIN sme_caps sc ON sc.category = cr.category
    JOIN sme_opted_in oi ON true
    WHERE cr.total_w > 0
  ),
  sme_in_rem AS (
    SELECT category,
           (remaining - sum(base_part))::numeric AS rem
    FROM sme_in_base
    GROUP BY category, remaining
  ),
  sme_cat_parts AS (
    -- Negative/zero net splits equally within own category
    SELECT ia.app_id,
           (floor(cn.net / nullif(cn.total_cnt, 0)) + CASE WHEN row_number() OVER (PARTITION BY cn.category ORDER BY coalesce(ia.allot_id, ia.app_id)::text ASC) <= (cn.net - floor(cn.net / nullif(cn.total_cnt, 0)) * cn.total_cnt) THEN 1 ELSE 0 END) AS part
    FROM cat_net cn
    JOIN ipo_apps ia ON ia.category = cn.category
    WHERE v_ipo.type = 'SME' AND cn.net <= 0
    UNION ALL
    -- Positive net: opted-out PANs in own category take floor(P/N)
    SELECT ia.app_id, floor(cn.net / nullif(cn.total_cnt, 0)) AS part
    FROM cat_net cn
    JOIN ipo_apps ia ON ia.category = cn.category
    WHERE v_ipo.type = 'SME' AND cn.net > 0 AND ia.lot_opt_out
    UNION ALL
    -- Positive net: remainder distributed across combined opted-in pool
    SELECT sib.app_id,
           (sib.base_part + CASE WHEN sib.rn <= sir.rem THEN 1 ELSE 0 END) AS part
    FROM sme_in_base sib
    JOIN sme_in_rem sir ON sir.category = sib.category
  ),
  sme_pool AS (
    SELECT ia.app_id, coalesce(sum(scp.part), 0) AS pool_share
    FROM ipo_apps ia
    LEFT JOIN sme_cat_parts scp ON scp.app_id = ia.app_id
    WHERE v_ipo.type = 'SME'
    GROUP BY ia.app_id
  ),
  app_pool AS (
    SELECT ia.*,
           coalesce(mp.pool_share, sp.pool_share, 0)::numeric AS total_pool_share,
           coalesce(ab.bonus_amt, 0)::numeric AS bonus_amt
    FROM ipo_apps ia
    LEFT JOIN mb_pool mp ON mp.app_id = ia.app_id
    LEFT JOIN sme_pool sp ON sp.app_id = ia.app_id
    LEFT JOIN app_bonus ab ON ab.app_id = ia.app_id
  ),
  -- Funding slices per application (mirrors contributorSlices in db.js)
  stored_contribs AS (
    SELECT ac.application_id AS app_id,
           ac.pan_id,
           coalesce(fp.member_id, ac.member_id) AS member_id,
           ac.amount
    FROM application_contributors ac
    LEFT JOIN pan_accounts fp ON fp.id = ac.pan_id
    WHERE ac.application_id IN (SELECT app_id FROM app_pool)
  ),
  app_funder_list AS (
    SELECT ap.app_id, ap.pan_id AS app_pan_id, ap.holder_member_id, ap.funding_mode, ap.total_pool_share,
           sc.pan_id AS slice_pan_id, sc.member_id AS slice_member_id, sc.amount AS weight_raw
    FROM app_pool ap
    JOIN stored_contribs sc ON sc.app_id = ap.app_id
    WHERE ap.funding_mode IN ('equal', 'amount', 'percent', 'pans')
    UNION ALL
    -- Always include holder PAN if not in stored_contribs
    SELECT ap.app_id, ap.pan_id, ap.holder_member_id, ap.funding_mode, ap.total_pool_share,
           ap.pan_id, ap.holder_member_id, NULL::numeric
    FROM app_pool ap
    WHERE ap.funding_mode IN ('equal', 'amount', 'percent', 'pans')
      AND EXISTS (SELECT 1 FROM stored_contribs sc WHERE sc.app_id = ap.app_id)
      AND NOT EXISTS (
        SELECT 1 FROM stored_contribs sc
        WHERE sc.app_id = ap.app_id
          AND ((sc.pan_id IS NOT NULL AND sc.pan_id = ap.pan_id) OR (sc.pan_id IS NULL AND sc.member_id = ap.holder_member_id))
      )
  ),
  app_funder_weights AS (
    SELECT fl.*,
           CASE WHEN fl.funding_mode = 'equal' THEN 1::numeric ELSE greatest(coalesce(fl.weight_raw, 0), 0)::numeric END AS w,
           sum(CASE WHEN fl.funding_mode = 'equal' THEN 1::numeric ELSE greatest(coalesce(fl.weight_raw, 0), 0)::numeric END) OVER (PARTITION BY fl.app_id) AS total_w,
           row_number() OVER (PARTITION BY fl.app_id ORDER BY coalesce(fl.slice_pan_id::text, fl.slice_member_id::text) ASC) AS rn
    FROM app_funder_list fl
  ),
  app_slices AS (
    -- Funded applications with positive total weight
    SELECT fw.app_id, fw.slice_pan_id, fw.slice_member_id,
           (floor(fw.total_pool_share * fw.w / nullif(fw.total_w, 0))
            + CASE WHEN fw.rn <= (fw.total_pool_share - sum(floor(fw.total_pool_share * fw.w / nullif(fw.total_w, 0))) OVER (PARTITION BY fw.app_id)) THEN 1 ELSE 0 END)::numeric AS slice_amt,
           true AS is_funded
    FROM app_funder_weights fw
    WHERE fw.total_w > 0
    UNION ALL
    -- Unfunded applications (or funded with zero total weight): holder keeps all
    SELECT ap.app_id, ap.pan_id, ap.holder_member_id, ap.total_pool_share, false AS is_funded
    FROM app_pool ap
    WHERE NOT EXISTS (SELECT 1 FROM app_funder_weights fw WHERE fw.app_id = ap.app_id AND fw.total_w > 0)
  ),
  own_apps AS (
    SELECT ap.*,
           coalesce(hs.slice_amt, 0) AS kept_pool_share,
           coalesce(hs.is_funded, false) AS is_funded,
           s.status AS settle_status
    FROM app_pool ap
    LEFT JOIN app_slices hs ON hs.app_id = ap.app_id AND hs.slice_pan_id = ap.pan_id
    LEFT JOIN settlements s ON v_has_pool AND s.pool_id = v_pool.id AND s.member_id = ap.holder_member_id AND s.category = ap.category
    WHERE ap.pan_id IN (SELECT id FROM my_pans)
  ),
  funded_apps AS (
    SELECT ap.app_id, ap.pan_id AS app_pan_id, ap.holder_name AS app_holder, ap.holder_member_id,
           hm.name AS holder_member_name, mask_pan(ap.pan) AS holder_pan_masked,
           ap.category, ap.lots, ap.allot_status, ap.shares, ap.gain, ap.funding_mode,
           sl.slice_pan_id AS funder_pan_id,
           coalesce(fp.holder_name, fm.name) AS funder_holder,
           CASE WHEN fp.pan IS NOT NULL THEN mask_pan(fp.pan) ELSE NULL END AS funder_pan_masked,
           sl.slice_amt AS amount,
           (ap.holder_member_id = v_member_id) AS self_family,
           s.status AS settle_status
    FROM app_slices sl
    JOIN app_pool ap ON ap.app_id = sl.app_id
    JOIN members hm ON hm.id = ap.holder_member_id
    LEFT JOIN pan_accounts fp ON fp.id = sl.slice_pan_id
    LEFT JOIN members fm ON fm.id = sl.slice_member_id
    LEFT JOIN settlements s ON v_has_pool AND s.pool_id = v_pool.id AND s.member_id = sl.slice_member_id AND s.category = ap.category
    WHERE sl.is_funded
      AND (sl.slice_pan_id IN (SELECT id FROM my_pans) OR (sl.slice_pan_id IS NULL AND sl.slice_member_id = v_member_id))
      AND NOT (ap.pan_id IN (SELECT id FROM my_pans) AND sl.slice_pan_id = ap.pan_id)
  )
  SELECT jsonb_build_object(
    'ipo', jsonb_build_object(
      'id',         v_ipo.id,
      'name',       v_ipo.name,
      'short',      coalesce(v_ipo.short_name, split_part(v_ipo.name, ' ', 1)),
      'type',       v_ipo.type,
      'status',     v_ipo.status,
      'open_date',  v_ipo.open_date,
      'close_date', v_ipo.close_date,
      'allot_date', v_ipo.allot_date,
      'list_date',  v_ipo.list_date,
      'pool_status', CASE WHEN v_has_pool THEN v_pool.status ELSE NULL END,
      'finalized',  v_finalized
    ),
    'own_apps', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'app_id',          oa.app_id,
        'pan_id',          oa.pan_id,
        'holder',          oa.holder_name,
        'relation',        oa.relation,
        'pan_masked',      mask_pan(oa.pan),
        'category',        oa.category,
        'lots',            oa.lots,
        'allot_status',    oa.allot_status,
        'shares',          oa.shares,
        'gain',            oa.gain,
        'funding_mode',    CASE WHEN oa.is_funded THEN oa.funding_mode ELSE NULL END,
        'total_pan_pool',  round(oa.total_pool_share),
        'pool_share',      round(oa.kept_pool_share),
        'bonus',           round(oa.bonus_amt),
        'total',           round(oa.kept_pool_share + oa.bonus_amt),
        'settle_status',   coalesce(lower(oa.settle_status), CASE WHEN oa.allot_status = 'allotted' THEN 'awaiting' ELSE '-' END),
        'funders', CASE WHEN oa.is_funded THEN (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
            'holder',      coalesce(fp.holder_name, fm.name),
            'member_name', fm.name,
            'is_holder',   (sl.slice_pan_id = oa.pan_id),
            'is_self',     (sl.slice_member_id = v_member_id),
            'amount',      round(sl.slice_amt)
          ) ORDER BY (sl.slice_pan_id = oa.pan_id) DESC, round(sl.slice_amt) DESC), '[]'::jsonb)
          FROM app_slices sl
          LEFT JOIN pan_accounts fp ON fp.id = sl.slice_pan_id
          LEFT JOIN members fm ON fm.id = sl.slice_member_id
          WHERE sl.app_id = oa.app_id
        ) ELSE '[]'::jsonb END
      ) ORDER BY oa.category, oa.holder_name)
      FROM own_apps oa
    ), '[]'::jsonb),
    'funded_apps', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'app_id',            fa.app_id,
        'holder',            fa.app_holder,
        'holder_member',     fa.holder_member_name,
        'holder_pan_masked', fa.holder_pan_masked,
        'category',          fa.category,
        'lots',              fa.lots,
        'allot_status',      fa.allot_status,
        'shares',            fa.shares,
        'gain',              fa.gain,
        'funding_mode',      fa.funding_mode,
        'funder_holder',     fa.funder_holder,
        'funder_pan_masked', fa.funder_pan_masked,
        'amount',            round(fa.amount),
        'self_family',       fa.self_family,
        'settle_status',     coalesce(lower(fa.settle_status), CASE WHEN fa.allot_status = 'allotted' THEN 'awaiting' ELSE '-' END)
      ) ORDER BY fa.app_holder, fa.category)
      FROM funded_apps fa
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- Token-taking wrapper (matches migration 028 pattern).
CREATE OR REPLACE FUNCTION member_ipo_detail_t(p_token text, p_ipo_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  RETURN member_ipo_detail(_member_session_pan(p_token), p_ipo_id);
END;
$$;

REVOKE ALL ON FUNCTION member_ipo_detail(text, uuid)   FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION member_ipo_detail_t(text, uuid) FROM public;
GRANT EXECUTE ON FUNCTION member_ipo_detail_t(text, uuid) TO anon, authenticated;
