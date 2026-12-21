-- 034 — Keep member session PANs synced without requiring logout/login.
--
-- Previously, member_login / member_login_v2 captured `session.pans` once at
-- sign-in and persisted it in browser localStorage for 90 days. If the admin
-- later added a family PAN (e.g. Spouse) or reactivated/edited a PAN, already
-- logged-in devices (like an iPhone opening a WhatsApp apply link) kept showing
-- the old PAN list until the member manually logged out and back in.
--
-- member_pans_t(token) verifies the session token via _member_session_pan and
-- returns the fresh identity + active PAN list using the exact same head/sub
-- scope rules as member_login. Safe to run multiple times.

CREATE OR REPLACE FUNCTION member_pans_t(p_token text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_login_text text;
  v_pan        pan_accounts%ROWTYPE;
  v_member     members%ROWTYPE;
  v_is_head    boolean;
  v_pans       jsonb;
BEGIN
  v_login_text := _member_session_pan(p_token);

  SELECT * INTO v_pan
    FROM pan_accounts
    WHERE upper(pan) = upper(btrim(coalesce(v_login_text, ''))) AND status = 'Active'
    LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_member FROM members WHERE id = v_pan.member_id;
  v_is_head := (lower(btrim(v_pan.relation)) = 'self');

  IF v_is_head THEN
    SELECT coalesce(jsonb_agg(
             jsonb_build_object(
               'id',         pa.id,
               'holder',     pa.holder_name,
               'relation',   pa.relation,
               'pan_masked', mask_pan(pa.pan)
             ) ORDER BY pa.holder_name), '[]'::jsonb)
      INTO v_pans
      FROM pan_accounts pa
      WHERE pa.member_id = v_member.id AND pa.status = 'Active';
  ELSE
    v_pans := jsonb_build_array(jsonb_build_object(
      'id',         v_pan.id,
      'holder',     v_pan.holder_name,
      'relation',   v_pan.relation,
      'pan_masked', mask_pan(v_pan.pan)
    ));
  END IF;

  RETURN jsonb_build_object(
    'member_id',    v_member.id,
    'name',         v_member.name,
    'login_pan_id', v_pan.id,
    'login_holder', v_pan.holder_name,
    'is_head',      v_is_head,
    'pans',         v_pans
  );
END;
$$;

REVOKE ALL ON FUNCTION member_pans_t(text) FROM public;
GRANT EXECUTE ON FUNCTION member_pans_t(text) TO anon, authenticated;
