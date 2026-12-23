-- 035 — Applicant-reported funding groups & Linked IPO Combo Pools.
--
--   1. Member-apply funding selector:
--      * pool_members_t(p_token): returns active pool member profiles (id, name,
--        avatar_hue) for the MemberApply funding dropdown without exposing raw PANs.
--      * submit_applications: accepts optional `funding_mode` ('equal'|'amount'|'percent'|null)
--        and `contributors` ([{ member_id, pan_id, amount }]) per row, validates
--        active membership, resolves each member's primary active PAN server-side,
--        and stores the split cleanly in application_contributors so Admin and
--        Profit Pool see it immediately.
--      * my_ipo_applications: returns `funding_mode` and `contributors` so editing
--        an open application preserves & pre-fills funding details.
--      * ipo_applicants: returns `funding_mode` and `funding_count` for public
--        "Group funded" badges in Who's applied without exposing rupee splits.
--
--   2. Linked IPO Combo Pools (overlapping Day 1 + Day 2 IPOs):
--      * ipo_combos + ipo_combo_ipos tables: link 2+ IPOs on chosen categories
--        (typically ['bHNI']) so net profit/loss across all linked IPOs is shared
--        equally across every application in that combined bucket.
--      * member_ipo_detail: combo-aware category math & combo banner metadata so
--        #/me IPO breakdown matches Admin & Finalize to the rupee.

-- ── 1. Linked IPO Combo tables ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ipo_combos (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT,
  categories TEXT[] NOT NULL DEFAULT ARRAY['bHNI']::text[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ipo_combo_ipos (
  combo_id   UUID NOT NULL REFERENCES ipo_combos(id) ON DELETE CASCADE,
  ipo_id     UUID NOT NULL REFERENCES ipos(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (combo_id, ipo_id),
  UNIQUE (ipo_id)
);

CREATE INDEX IF NOT EXISTS ipo_combo_ipos_combo_idx ON ipo_combo_ipos (combo_id);

ALTER TABLE ipo_combos      ENABLE ROW LEVEL SECURITY;
ALTER TABLE ipo_combo_ipos  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "read_ipo_combos"       ON ipo_combos;
DROP POLICY IF EXISTS "admin_ipo_combos"      ON ipo_combos;
DROP POLICY IF EXISTS "read_ipo_combo_ipos"   ON ipo_combo_ipos;
DROP POLICY IF EXISTS "admin_ipo_combo_ipos"  ON ipo_combo_ipos;

CREATE POLICY "read_ipo_combos"       ON ipo_combos     FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "admin_ipo_combos"      ON ipo_combos     FOR ALL    TO authenticated USING (is_pool_admin()) WITH CHECK (is_pool_admin());
CREATE POLICY "read_ipo_combo_ipos"   ON ipo_combo_ipos FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY "admin_ipo_combo_ipos"  ON ipo_combo_ipos FOR ALL    TO authenticated USING (is_pool_admin()) WITH CHECK (is_pool_admin());

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE ipo_combos;     EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE ipo_combo_ipos; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ── 2. Active pool member list for MemberApply funding picker ────────────────
CREATE OR REPLACE FUNCTION pool_members_t(p_token text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_login_pan text := _member_session_pan(p_token);
  v_caller_id uuid;
  v_result    jsonb;
BEGIN
  SELECT pa.member_id INTO v_caller_id
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(v_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_caller_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id',         m.id,
           'name',       m.name,
           'avatar_hue', m.avatar_hue,
           'is_self',    (m.id = v_caller_id)
         ) ORDER BY m.name), '[]'::jsonb)
    INTO v_result
    FROM members m
    WHERE EXISTS (
      SELECT 1 FROM pan_accounts pa WHERE pa.member_id = m.id AND pa.status = 'Active'
    );

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION pool_members_t(text) FROM public;
GRANT EXECUTE ON FUNCTION pool_members_t(text) TO anon, authenticated;

-- ── 3. my_ipo_applications: include saved funding_mode & contributors ────────
CREATE OR REPLACE FUNCTION my_ipo_applications(p_login_pan text, p_ipo uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id uuid;
  v_login_pan uuid;
  v_is_head   boolean;
  v_result    jsonb;
BEGIN
  SELECT pa.member_id, pa.id, (lower(btrim(pa.relation)) = 'self')
    INTO v_member_id, v_login_pan, v_is_head
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(p_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_member_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'pan_id',       a.pan_id,
           'category',     a.category,
           'lots',         a.lots,
           'allot_status', al.status,
           'funding_mode', a.funding_mode,
           'contributors', coalesce((
             SELECT jsonb_agg(jsonb_build_object(
               'pan_id',      ac.pan_id,
               'member_id',   coalesce(fp.member_id, ac.member_id),
               'member_name', fm.name,
               'amount',      ac.amount
             ) ORDER BY (ac.pan_id = a.pan_id) DESC, ac.created_at ASC, ac.id ASC)
             FROM application_contributors ac
             LEFT JOIN pan_accounts fp ON fp.id = ac.pan_id
             JOIN members fm ON fm.id = coalesce(fp.member_id, ac.member_id)
             WHERE ac.application_id = a.id
           ), '[]'::jsonb)
         )), '[]'::jsonb)
    INTO v_result
    FROM applications a
    JOIN pan_accounts pa ON pa.id = a.pan_id AND pa.member_id = v_member_id
    LEFT JOIN allotments al ON al.application_id = a.id
    WHERE a.ipo_id = p_ipo
      AND (v_is_head OR a.pan_id = v_login_pan);

  RETURN v_result;
END;
$$;

-- ── 4. ipo_applicants: include public funding_mode & contributor count ───────
CREATE OR REPLACE FUNCTION ipo_applicants(p_login_pan text, p_ipo uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id uuid;
  v_result    jsonb;
BEGIN
  SELECT pa.member_id INTO v_member_id
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(p_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_member_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'pan_id',        a.pan_id,
           'holder',        pa.holder_name,
           'pan_masked',    mask_pan(pa.pan),
           'member_name',   m.name,
           'category',      a.category,
           'lots',          a.lots,
           'status',        coalesce(al.status, 'pending'),
           'shares',        al.shares,
           'sell_price',    al.sell_price,
           'gain',          al.gain,
           'funding_mode',  a.funding_mode,
           'funding_count', CASE WHEN a.funding_mode IS NOT NULL
             THEN (SELECT count(*)::int FROM application_contributors ac WHERE ac.application_id = a.id)
             ELSE 0 END
         ) ORDER BY pa.holder_name), '[]'::jsonb)
    INTO v_result
    FROM applications a
    JOIN pan_accounts pa ON pa.id = a.pan_id
    JOIN members m       ON m.id = pa.member_id
    LEFT JOIN allotments al ON al.application_id = a.id
    WHERE a.ipo_id = p_ipo;

  RETURN v_result;
END;
$$;

-- ── 5. submit_applications: save optional member-picked funding group ────────
CREATE OR REPLACE FUNCTION submit_applications(p_login_pan text, p_ipo uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_member_id     uuid;
  v_login_pan     uuid;
  v_is_head       boolean;
  v_type          text;
  v_status        text;
  v_close_date    date;
  v_finalized     boolean;
  r               jsonb;
  v_pan_id        uuid;
  v_cat           text;
  v_lots          int;
  v_app_id        uuid;
  v_fmode         text;
  v_contribs      jsonb;
  c               jsonb;
  v_c_member_id   uuid;
  v_c_pan_id      uuid;
  v_c_amount      numeric;
  v_has_holder    boolean;
  v_count         int := 0;
BEGIN
  IF jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) > 100 THEN
    RAISE EXCEPTION 'Too many applications in one request';
  END IF;

  SELECT pa.member_id, pa.id, (lower(btrim(pa.relation)) = 'self')
    INTO v_member_id, v_login_pan, v_is_head
    FROM pan_accounts pa
    WHERE upper(pa.pan) = upper(btrim(coalesce(p_login_pan, ''))) AND pa.status = 'Active'
    LIMIT 1;
  IF v_member_id IS NULL THEN
    RAISE EXCEPTION 'PAN not recognised';
  END IF;

  SELECT i.type, i.status, i.close_date INTO v_type, v_status, v_close_date FROM ipos i WHERE i.id = p_ipo;
  IF v_type IS NULL THEN
    RAISE EXCEPTION 'IPO not found';
  END IF;

  IF v_status IN ('Closed', 'Listed') THEN
    RAISE EXCEPTION 'Applications are closed for this IPO';
  END IF;

  IF v_close_date IS NOT NULL AND (now() AT TIME ZONE 'Asia/Kolkata')::date > v_close_date THEN
    RAISE EXCEPTION 'Applications for this IPO closed on %. Contact the admin if you need to make a change.', to_char(v_close_date, 'DD Mon YYYY');
  END IF;

  SELECT EXISTS (SELECT 1 FROM profit_pools pp WHERE pp.ipo_id = p_ipo) INTO v_finalized;
  IF v_finalized THEN
    RAISE EXCEPTION 'Applications are closed for this IPO';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  LOOP
    v_pan_id := (r->>'pan_id')::uuid;
    v_lots   := greatest(1, coalesce((r->>'lots')::int, 1));

    IF NOT v_is_head AND v_pan_id <> v_login_pan THEN
      RAISE EXCEPTION 'You can only apply for your own PAN';
    END IF;

    PERFORM 1 FROM pan_accounts
      WHERE id = v_pan_id AND member_id = v_member_id AND status = 'Active';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PAN does not belong to you';
    END IF;

    v_cat := coalesce(r->>'category', 'Retail');
    IF v_cat NOT IN ('SME', 'Retail', 'sHNI', 'bHNI') THEN
      v_cat := 'Retail';
    END IF;

    INSERT INTO applications (ipo_id, pan_id, category, lots)
      VALUES (p_ipo, v_pan_id, v_cat, v_lots)
      ON CONFLICT (ipo_id, pan_id)
      DO UPDATE SET category = EXCLUDED.category, lots = EXCLUDED.lots
      RETURNING id INTO v_app_id;

    INSERT INTO allotments (application_id, status, shares, gain)
      VALUES (v_app_id, 'pending', 0, 0)
      ON CONFLICT (application_id) DO NOTHING;

    -- Save or clear member-declared funding group when supplied
    IF r ? 'funding_mode' THEN
      v_fmode := nullif(btrim(coalesce(r->>'funding_mode', '')), '');
      IF v_fmode IN ('equal', 'amount', 'percent') THEN
        v_contribs := coalesce(r->'contributors', '[]'::jsonb);
        IF jsonb_array_length(v_contribs) > 0 THEN
          UPDATE applications SET funding_mode = v_fmode WHERE id = v_app_id;
          DELETE FROM application_contributors WHERE application_id = v_app_id;
          v_has_holder := false;
          FOR c IN SELECT * FROM jsonb_array_elements(v_contribs)
          LOOP
            v_c_member_id := nullif(btrim(coalesce(c->>'member_id', '')), '')::uuid;
            v_c_pan_id    := nullif(btrim(coalesce(c->>'pan_id', '')), '')::uuid;
            v_c_amount    := CASE WHEN nullif(btrim(coalesce(c->>'amount', '')), '') IS NOT NULL
                                  THEN greatest(0, (c->>'amount')::numeric)
                                  ELSE NULL END;

            IF v_c_pan_id IS NOT NULL THEN
              SELECT pa.id, pa.member_id INTO v_c_pan_id, v_c_member_id
                FROM pan_accounts pa
                WHERE pa.id = v_c_pan_id AND pa.status = 'Active'
                LIMIT 1;
            ELSIF v_c_member_id IS NOT NULL THEN
              IF v_c_member_id = v_member_id THEN
                v_c_pan_id := v_pan_id;
              ELSE
                SELECT pa.id INTO v_c_pan_id
                  FROM pan_accounts pa
                  WHERE pa.member_id = v_c_member_id AND pa.status = 'Active'
                  ORDER BY (lower(btrim(pa.relation)) = 'self') DESC, pa.created_at ASC, pa.id ASC
                  LIMIT 1;
              END IF;
            END IF;

            IF v_c_pan_id IS NOT NULL AND v_c_member_id IS NOT NULL THEN
              IF v_c_pan_id = v_pan_id THEN v_has_holder := true; END IF;
              INSERT INTO application_contributors (application_id, pan_id, member_id, amount)
                VALUES (v_app_id, v_c_pan_id, v_c_member_id, CASE WHEN v_fmode IN ('amount', 'percent') THEN v_c_amount ELSE NULL END)
                ON CONFLICT (application_id, pan_id) WHERE pan_id IS NOT NULL
                DO UPDATE SET member_id = EXCLUDED.member_id, amount = EXCLUDED.amount;
            END IF;
          END LOOP;

          IF NOT v_has_holder THEN
            INSERT INTO application_contributors (application_id, pan_id, member_id, amount)
              VALUES (v_app_id, v_pan_id, v_member_id, NULL)
              ON CONFLICT (application_id, pan_id) WHERE pan_id IS NOT NULL DO NOTHING;
          END IF;
        ELSE
          UPDATE applications SET funding_mode = NULL WHERE id = v_app_id;
          DELETE FROM application_contributors WHERE application_id = v_app_id;
        END IF;
      ELSE
        UPDATE applications SET funding_mode = NULL WHERE id = v_app_id;
        DELETE FROM application_contributors WHERE application_id = v_app_id;
      END IF;
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'count', v_count);
END;
$$;

-- ── 6. member_ipo_detail: Linked IPO combo support + combo banner metadata ───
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
  v_combo_id     uuid;
  v_combo_name   text;
  v_combo_cats   text[];
  v_combo_peers  jsonb;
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
  IF v_ipo.id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_pool FROM profit_pools WHERE ipo_id = p_ipo_id;
  v_has_pool := (v_pool.id IS NOT NULL);
  IF v_has_pool THEN
    SELECT EXISTS (SELECT 1 FROM settlements s WHERE s.pool_id = v_pool.id) INTO v_finalized;
  END IF;

  SELECT stcg_rate, brokerage, bonus_rate
    INTO v_set_stcg, v_set_brok, v_set_bonus
    FROM pool_settings WHERE id = 1;

  v_stcg  := coalesce(CASE WHEN v_has_pool THEN v_pool.stcg_rate  ELSE NULL END, v_set_stcg,  20);
  v_brok  := coalesce(CASE WHEN v_has_pool THEN v_pool.brokerage  ELSE NULL END, v_set_brok,  0);
  v_bonus := coalesce(CASE WHEN v_has_pool THEN v_pool.bonus_rate ELSE NULL END, v_set_bonus, 0);

  SELECT ic.id, ic.name, ic.categories
    INTO v_combo_id, v_combo_name, v_combo_cats
    FROM ipo_combo_ipos ici
    JOIN ipo_combos ic ON ic.id = ici.combo_id
    WHERE ici.ipo_id = p_ipo_id
    LIMIT 1;

  IF v_combo_id IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id',    i.id,
             'name',  i.name,
             'short', coalesce(i.short_name, split_part(i.name, ' ', 1))
           ) ORDER BY i.open_date DESC NULLS LAST, i.name), '[]'::jsonb)
      INTO v_combo_peers
      FROM ipo_combo_ipos ici
      JOIN ipos i ON i.id = ici.ipo_id
      WHERE ici.combo_id = v_combo_id;
  END IF;

  WITH my_pans AS (
    SELECT id FROM pan_accounts
    WHERE (v_is_head AND member_id = v_member_id) OR (NOT v_is_head AND id = v_login_pan)
  ),
  scope_ipos AS (
    SELECT ici.ipo_id FROM ipo_combo_ipos ici WHERE v_combo_id IS NOT NULL AND ici.combo_id = v_combo_id
    UNION
    SELECT p_ipo_id
  ),
  scope_rates AS (
    SELECT si.ipo_id,
           coalesce(pp.stcg_rate,  v_set_stcg,  20) AS r_stcg,
           coalesce(pp.brokerage,  v_set_brok,  0)  AS r_brok,
           coalesce(pp.bonus_rate, v_set_bonus, 0)  AS r_bonus
    FROM scope_ipos si
    LEFT JOIN profit_pools pp ON pp.ipo_id = si.ipo_id
  ),
  scope_apps AS (
    SELECT a.id AS app_id,
           a.ipo_id,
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
    WHERE a.ipo_id IN (SELECT ipo_id FROM scope_ipos)
  ),
  scope_cat_gross AS (
    SELECT sa.ipo_id, sa.category,
           sum(CASE WHEN sa.allot_status = 'allotted' THEN sa.gain ELSE 0 END)::numeric AS gross,
           count(*) FILTER (WHERE sa.allot_status = 'allotted')::int AS allot_cnt,
           count(*)::int AS total_cnt
    FROM scope_apps sa
    GROUP BY sa.ipo_id, sa.category
  ),
  scope_brok_basis AS (
    SELECT scg.ipo_id, scg.category, scg.gross, sr.r_brok,
           EXISTS (SELECT 1 FROM scope_cat_gross g2 WHERE g2.ipo_id = scg.ipo_id AND g2.gross > 0) AS any_pos
    FROM scope_cat_gross scg
    JOIN scope_rates sr ON sr.ipo_id = scg.ipo_id
  ),
  scope_brok_elig AS (
    SELECT ipo_id, category, r_brok, greatest(0, gross) AS w,
           row_number() OVER (PARTITION BY ipo_id ORDER BY category) AS rn,
           count(*) OVER (PARTITION BY ipo_id) AS cnt,
           sum(greatest(0, gross)) OVER (PARTITION BY ipo_id) AS sum_w
    FROM scope_brok_basis
    WHERE (NOT any_pos) OR gross > 0
  ),
  scope_brok_raw AS (
    SELECT ipo_id, category, r_brok, rn, cnt,
           CASE
             WHEN sum_w > 0 THEN round(r_brok * w / nullif(sum_w, 0))
             ELSE floor(r_brok / greatest(cnt, 1))
           END AS raw_share
    FROM scope_brok_elig
  ),
  scope_cat_brok AS (
    SELECT scg.ipo_id, scg.category,
           CASE
             -- In a linked combo, an IPO with 0 allotments had no sell trade and carries ₹0 sell brokerage
             WHEN v_combo_id IS NOT NULL AND scg.category = ANY(coalesce(v_combo_cats, ARRAY[]::text[])) AND scg.allot_cnt = 0
               THEN 0::numeric
             ELSE coalesce(
               CASE
                 WHEN sbr.rn = sbr.cnt THEN sbr.r_brok - coalesce((SELECT sum(r2.raw_share) FROM scope_brok_raw r2 WHERE r2.ipo_id = scg.ipo_id AND r2.rn < sbr.cnt), 0)
                 ELSE sbr.raw_share
               END,
               0
             )::numeric
           END AS brok_amt
    FROM scope_cat_gross scg
    LEFT JOIN scope_brok_raw sbr ON sbr.ipo_id = scg.ipo_id AND sbr.category = scg.category
  ),
  scope_cat_math AS (
    SELECT scg.ipo_id, scg.category, scg.gross, scg.total_cnt, scb.brok_amt,
           CASE WHEN scg.gross > 0 THEN round(scg.gross * sr.r_stcg / 100.0) ELSE 0 END AS stcg_amt,
           (scg.gross - CASE WHEN scg.gross > 0 THEN round(scg.gross * sr.r_stcg / 100.0) ELSE 0 END) AS after_tax,
           CASE
             WHEN sr.r_bonus > 0 AND (scg.gross - CASE WHEN scg.gross > 0 THEN round(scg.gross * sr.r_stcg / 100.0) ELSE 0 END) > 0
               THEN round((scg.gross - CASE WHEN scg.gross > 0 THEN round(scg.gross * sr.r_stcg / 100.0) ELSE 0 END) * sr.r_bonus / 100.0)
             ELSE 0
           END AS bonus_total
    FROM scope_cat_gross scg
    JOIN scope_cat_brok scb ON scb.ipo_id = scg.ipo_id AND scb.category = scg.category
    JOIN scope_rates sr ON sr.ipo_id = scg.ipo_id
  ),
  scope_cat_net AS (
    SELECT ipo_id, category, gross, total_cnt, brok_amt, stcg_amt, after_tax, bonus_total,
           (after_tax - bonus_total - brok_amt) AS net
    FROM scope_cat_math
  ),
  combo_cat_totals AS (
    SELECT scn.category,
           sum(scn.net)::numeric AS combo_net,
           sum(scn.total_cnt)::int AS combo_cnt
    FROM scope_cat_net scn
    WHERE v_combo_id IS NOT NULL AND scn.category = ANY(coalesce(v_combo_cats, ARRAY[]::text[]))
    GROUP BY scn.category
  ),
  combo_pool AS (
    SELECT sa.app_id,
           (floor(cct.combo_net / nullif(cct.combo_cnt, 0))
            + CASE WHEN row_number() OVER (PARTITION BY sa.category ORDER BY coalesce(sa.allot_id, sa.app_id)::text ASC)
                     <= (cct.combo_net - floor(cct.combo_net / nullif(cct.combo_cnt, 0)) * cct.combo_cnt)
                   THEN 1 ELSE 0 END)::numeric AS pool_share
    FROM scope_apps sa
    JOIN combo_cat_totals cct ON cct.category = sa.category
    WHERE sa.ipo_id = p_ipo_id
  ),
  ipo_apps AS (
    SELECT sa.* FROM scope_apps sa WHERE sa.ipo_id = p_ipo_id
  ),
  cat_net AS (
    SELECT category, gross, total_cnt, brok_amt, stcg_amt, after_tax, bonus_total, net,
           CASE WHEN total_cnt > 0 THEN floor(net / nullif(total_cnt, 0)) ELSE 0 END AS per_pan,
           net - (CASE WHEN total_cnt > 0 THEN floor(net / nullif(total_cnt, 0)) ELSE 0 END) * total_cnt AS rem
    FROM scope_cat_net
    WHERE ipo_id = p_ipo_id
  ),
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
  mb_pool AS (
    SELECT ia.app_id,
           (cn.per_pan + CASE WHEN row_number() OVER (PARTITION BY ia.category ORDER BY coalesce(ia.allot_id, ia.app_id)::text ASC) <= cn.rem THEN 1 ELSE 0 END) AS pool_share
    FROM ipo_apps ia
    JOIN cat_net cn ON cn.category = ia.category
    WHERE v_ipo.type <> 'SME'
  ),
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
    SELECT ia.app_id,
           (floor(cn.net / nullif(cn.total_cnt, 0)) + CASE WHEN row_number() OVER (PARTITION BY cn.category ORDER BY coalesce(ia.allot_id, ia.app_id)::text ASC) <= (cn.net - floor(cn.net / nullif(cn.total_cnt, 0)) * cn.total_cnt) THEN 1 ELSE 0 END) AS part
    FROM cat_net cn
    JOIN ipo_apps ia ON ia.category = cn.category
    WHERE v_ipo.type = 'SME' AND cn.net <= 0
    UNION ALL
    SELECT ia.app_id, floor(cn.net / nullif(cn.total_cnt, 0)) AS part
    FROM cat_net cn
    JOIN ipo_apps ia ON ia.category = cn.category
    WHERE v_ipo.type = 'SME' AND cn.net > 0 AND ia.lot_opt_out
    UNION ALL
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
           coalesce(cp.pool_share, mp.pool_share, sp.pool_share, 0)::numeric AS total_pool_share,
           coalesce(ab.bonus_amt, 0)::numeric AS bonus_amt
    FROM ipo_apps ia
    LEFT JOIN combo_pool cp ON cp.app_id = ia.app_id
    LEFT JOIN mb_pool mp ON mp.app_id = ia.app_id
    LEFT JOIN sme_pool sp ON sp.app_id = ia.app_id
    LEFT JOIN app_bonus ab ON ab.app_id = ia.app_id
  ),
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
    SELECT fw.app_id, fw.slice_pan_id, fw.slice_member_id,
           (floor(fw.total_pool_share * fw.w / nullif(fw.total_w, 0))
            + CASE WHEN fw.rn <= (fw.total_pool_share - sum(floor(fw.total_pool_share * fw.w / nullif(fw.total_w, 0))) OVER (PARTITION BY fw.app_id)) THEN 1 ELSE 0 END)::numeric AS slice_amt,
           true AS is_funded
    FROM app_funder_weights fw
    WHERE fw.total_w > 0
    UNION ALL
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
      'id',          v_ipo.id,
      'name',        v_ipo.name,
      'short',       coalesce(v_ipo.short_name, split_part(v_ipo.name, ' ', 1)),
      'type',        v_ipo.type,
      'status',      v_ipo.status,
      'open_date',   v_ipo.open_date,
      'close_date',  v_ipo.close_date,
      'allot_date',  v_ipo.allot_date,
      'list_date',   v_ipo.list_date,
      'pool_status', CASE WHEN v_has_pool THEN v_pool.status ELSE NULL END,
      'finalized',   v_finalized,
      'combo', CASE WHEN v_combo_id IS NOT NULL THEN jsonb_build_object(
        'id',         v_combo_id,
        'name',       v_combo_name,
        'categories', to_jsonb(v_combo_cats),
        'ipos',       coalesce(v_combo_peers, '[]'::jsonb)
      ) ELSE NULL END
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
