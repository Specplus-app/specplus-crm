/*
# Require a verified authenticator (MFA) for platform admin access

Platform admins (profiles.role = 'admin') must now present an aal2 session
(password + verified TOTP authenticator code) before the database grants any
admin-only data or action. A password-only (aal1) admin session gets no admin
access at all. Shop staff ('shop_user') and anonymous customer flows are
unchanged.

1. Helpers
   - admin_mfa_satisfied(p_actor_id): true when the request is an end-user API
     request whose JWT belongs to p_actor_id and carries aal = 'aal2'. Trusted
     server contexts (service_role requests, direct database sessions with no
     API claims such as migrations) return true: those callers authenticate the
     admin themselves (the Edge Functions check aal2 before acting).
   - assert_admin_mfa(p_actor_id): raises 42501 when admin_mfa_satisfied is
     false.

2. get_current_role()
   Every admin RLS policy (tables and storage.objects) and the shop
   subscription trigger authorize admins through get_current_role() = 'admin'.
   It now returns 'admin_mfa_required' for an admin whose session is not aal2.
   That value is non-NULL and matches no role, so every `= 'admin'`,
   `= 'shop_user'`, `IN (...)` and `IS [NOT] DISTINCT FROM` check denies it,
   including any `<> 'admin'` style check (a NULL there could let a call
   through).

3. Functions that read profiles.role directly
   build_sheet_staff_can_manage, legacy_photo_staff_for_lead,
   schedule_authorize, schedule_authorize_shop, mark_quote_sent,
   send_quote_follow_up, send_shop_quote_message and clone_vehicle_template
   are redefined unchanged except that their admin branch now also requires
   admin_mfa_satisfied. quote_viewer_is_staff is intentionally unchanged: it
   only restricts (a staff viewer cannot act as the customer), it grants no
   data or action.

4. profiles: an admin can read their own profile row at any assurance level
   The only profiles SELECT policy an admin matched was admin_select_profiles,
   which now needs aal2. admin_select_own_profile lets an admin read just their
   own row so the app can recognise them and ask for the authenticator code.
   It grants nothing else and does not touch update permissions.
*/

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_mfa_satisfied(p_actor_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    -- Trusted server contexts: service_role API requests and direct database
    -- sessions (no API claims at all). They verify the admin's aal2 session
    -- themselves before passing an actor id.
    WHEN coalesce(auth.jwt() ->> 'role', '') IN ('', 'service_role') THEN true
    -- End-user API requests: the admin must be the caller and the caller's
    -- session must have passed the second factor.
    ELSE p_actor_id IS NOT NULL
      AND p_actor_id = auth.uid()
      AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
  END;
$$;

CREATE OR REPLACE FUNCTION public.assert_admin_mfa(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.admin_mfa_satisfied(p_actor_id) THEN
    RAISE EXCEPTION 'Admin access requires a verified authenticator code'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_mfa_satisfied(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_mfa_satisfied(uuid) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_admin_mfa(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assert_admin_mfa(uuid) FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. get_current_role(): admins count as admins only with an aal2 session
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_current_role()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p.role = 'admin' AND NOT public.admin_mfa_satisfied(p.id) THEN 'admin_mfa_required'
    ELSE p.role
  END
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- 3. Functions that check profiles.role themselves
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.build_sheet_staff_can_manage(p_sheet_shop_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND (
        (p.role = 'admin' AND public.admin_mfa_satisfied(p.id))
        OR (p.role = 'shop_user' AND p_sheet_shop_id IS NOT NULL AND p.shop_id = p_sheet_shop_id)
      )
  );
$function$;

CREATE OR REPLACE FUNCTION public.legacy_photo_staff_for_lead(p_lead_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.leads l ON l.id = p_lead_id
    WHERE p.id = auth.uid()
      AND ((p.role = 'admin' AND public.admin_mfa_satisfied(p.id)) OR (p.role = 'shop_user' AND p.shop_id = l.shop_id))
  );
$function$;

CREATE OR REPLACE FUNCTION public.schedule_authorize(p_actor_id uuid, p_shop_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_role text;
  v_shop uuid;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT p.role, p.shop_id INTO v_role, v_shop FROM public.profiles p WHERE p.id = p_actor_id;
  IF v_role = 'admin' THEN
    PERFORM public.assert_admin_mfa(p_actor_id);
    RETURN v_role;
  END IF;
  IF v_role IS DISTINCT FROM 'shop_user' OR v_shop IS DISTINCT FROM p_shop_id THEN
    RAISE EXCEPTION 'Lead not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF public.schedule_shop_is_read_only(p_shop_id) THEN
    RAISE EXCEPTION 'Your account is read-only. Reactivate your subscription to change schedules.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_role;
END;
$function$;

CREATE OR REPLACE FUNCTION public.schedule_authorize_shop(p_actor_id uuid, p_shop_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_role text;
  v_shop uuid;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = p_shop_id) THEN
    RAISE EXCEPTION 'Shop not found' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT p.role, p.shop_id INTO v_role, v_shop FROM public.profiles p WHERE p.id = p_actor_id;
  IF v_role = 'admin' THEN
    PERFORM public.assert_admin_mfa(p_actor_id);
    RETURN v_role;
  END IF;
  IF v_role IS DISTINCT FROM 'shop_user' OR v_shop IS DISTINCT FROM p_shop_id THEN
    RAISE EXCEPTION 'Shop not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF public.schedule_shop_is_read_only(p_shop_id) THEN
    RAISE EXCEPTION 'Your account is read-only. Reactivate your subscription to change availability.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_role;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_quote_sent(p_quote_id uuid, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_quote public.quotes%ROWTYPE;
  v_role text;
  v_actor_shop uuid;
BEGIN
  SELECT * INTO v_quote FROM public.quotes q WHERE q.id = p_quote_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_quote.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft quotes can be sent' USING ERRCODE = 'check_violation';
  END IF;

  SELECT p.role, p.shop_id INTO v_role, v_actor_shop FROM public.profiles p WHERE p.id = p_actor_id;
  IF NOT (v_role = 'admin' OR (v_role = 'shop_user' AND v_actor_shop = v_quote.shop_id)) THEN
    RAISE EXCEPTION 'Not allowed to send this quote' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role = 'admin' THEN
    PERFORM public.assert_admin_mfa(p_actor_id);
  END IF;

  IF jsonb_array_length(v_quote.selected_parts) = 0 AND jsonb_array_length(v_quote.custom_line_items) = 0 THEN
    RAISE EXCEPTION 'A quote needs at least one item before it can be sent' USING ERRCODE = 'check_violation';
  END IF;
  IF v_quote.expires_at IS NOT NULL AND v_quote.expires_at < current_date THEN
    RAISE EXCEPTION 'The expiration date is in the past' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM set_config('specplus.actor_type', v_role, true);
  PERFORM set_config('specplus.actor_id', p_actor_id::text, true);

  UPDATE public.quotes SET status = 'sent', sent_at = now() WHERE id = v_quote.id;

  RETURN (
    SELECT jsonb_build_object('id', q.id, 'status', q.status, 'sent_at', q.sent_at, 'public_token', q.public_token)
    FROM public.quotes q WHERE q.id = v_quote.id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.send_quote_follow_up(p_quote_id uuid, p_body text, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_shop uuid;
  v_quote public.quotes%ROWTYPE;
  v_lead public.leads%ROWTYPE;
  v_body text := btrim(coalesce(p_body, ''));
  v_existing public.quote_messages%ROWTYPE;
  v_last timestamptz;
  v_message public.quote_messages%ROWTYPE;
  v_customer_email text;
  v_alert text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.role, p.shop_id INTO v_role, v_shop FROM public.profiles p WHERE p.id = v_uid;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'shop_user') THEN
    RAISE EXCEPTION 'Not allowed to send follow-ups' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role = 'admin' THEN
    PERFORM public.assert_admin_mfa(v_uid);
  END IF;

  SELECT * INTO v_quote FROM public.quotes q WHERE q.id = p_quote_id;
  IF NOT FOUND OR (v_role = 'shop_user' AND v_quote.shop_id IS DISTINCT FROM v_shop) THEN
    RAISE EXCEPTION 'Quote not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_role = 'shop_user' AND public.schedule_shop_is_read_only(v_quote.shop_id) THEN
    RAISE EXCEPTION 'Your account is read-only. Reactivate your subscription to send follow-ups.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Quote, then lead: the lifecycle order (see header). Each lock waits for
  -- any in-flight approval, revision send or status change to commit, and
  -- returns the row as it is afterwards.
  SELECT * INTO v_quote FROM public.quotes q WHERE q.id = p_quote_id FOR UPDATE;
  SELECT * INTO v_lead FROM public.leads l WHERE l.id = v_quote.lead_id FOR NO KEY UPDATE;

  -- A retried request returns what it already posted, even if the quote has
  -- since become ineligible.
  IF p_request_id IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.quote_messages m WHERE m.follow_up_request_id = p_request_id;
    IF FOUND THEN
      IF v_existing.quote_id IS DISTINCT FROM v_quote.id THEN
        RAISE EXCEPTION 'Follow-up request id already used' USING ERRCODE = 'unique_violation';
      END IF;
      RETURN jsonb_build_object('ok', true, 'duplicate', true,
        'message_id', v_existing.id, 'created_at', v_existing.created_at, 'alert', 'already_handled');
    END IF;
  END IF;

  IF char_length(v_body) NOT BETWEEN 1 AND 5000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_message');
  END IF;

  -- Eligibility, from the locked rows.
  IF v_lead.status IN ('completed', 'lost') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_eligible', 'reason', 'lead_' || v_lead.status);
  END IF;
  IF v_quote.status NOT IN ('sent', 'viewed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_eligible', 'reason', v_quote.status);
  END IF;
  IF v_quote.superseded_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_eligible', 'reason', 'superseded');
  END IF;
  IF v_quote.expires_at IS NOT NULL AND v_quote.expires_at < current_date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_eligible', 'reason', 'expired');
  END IF;

  SELECT max(m.created_at) INTO v_last
  FROM public.quote_messages m
  WHERE m.lead_id = v_quote.lead_id AND m.is_follow_up;
  IF v_last IS NOT NULL AND v_last > now() - interval '24 hours' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cooldown',
      'last_follow_up_at', v_last, 'next_allowed_at', v_last + interval '24 hours');
  END IF;

  INSERT INTO public.quote_messages (lead_id, quote_id, shop_id, sender_type, sender_id, body, is_follow_up, follow_up_request_id)
  VALUES (v_quote.lead_id, v_quote.id, v_quote.shop_id, v_role, v_uid, v_body, true, p_request_id)
  RETURNING * INTO v_message;

  -- The message is posted at this point. Report the alert separately: the
  -- notification trigger never blocks the message, so it may not have queued.
  v_customer_email := btrim(coalesce(v_lead.customer_email, ''));
  IF EXISTS (
    SELECT 1
    FROM public.lead_events le
    JOIN public.notification_events ne ON ne.lead_event_id = le.id
    JOIN public.notification_deliveries d ON d.event_id = ne.id
    WHERE le.lead_id = v_quote.lead_id
      AND le.event_type = 'quote_message_added'
      AND le.metadata ->> 'message_id' = v_message.id::text
      AND d.channel = 'email'
      AND d.recipient_type = 'customer'
  ) THEN
    v_alert := CASE WHEN v_customer_email ~ '^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$' THEN 'queued' ELSE 'no_customer_email' END;
  ELSE
    v_alert := 'not_queued';
  END IF;

  RETURN jsonb_build_object('ok', true, 'duplicate', false,
    'message_id', v_message.id, 'created_at', v_message.created_at, 'alert', v_alert);
END;
$function$;

CREATE OR REPLACE FUNCTION public.send_shop_quote_message(p_quote_id uuid, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_shop uuid;
  v_quote public.quotes%ROWTYPE;
  v_body text := btrim(coalesce(p_body, ''));
  v_message_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.role, p.shop_id INTO v_role, v_shop FROM public.profiles p WHERE p.id = v_uid;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'shop_user') THEN
    RAISE EXCEPTION 'Not allowed to send messages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role = 'admin' THEN
    PERFORM public.assert_admin_mfa(v_uid);
  END IF;

  SELECT * INTO v_quote FROM public.quotes q WHERE q.id = p_quote_id;
  IF NOT FOUND OR (v_role = 'shop_user' AND v_quote.shop_id IS DISTINCT FROM v_shop) THEN
    RAISE EXCEPTION 'Quote not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_quote.status = 'draft' THEN
    RAISE EXCEPTION 'Send the quote before messaging the customer' USING ERRCODE = 'check_violation';
  END IF;
  IF v_quote.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'This quote has been revised; reply on the current quote' USING ERRCODE = 'check_violation';
  END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Message must be between 1 and 5000 characters' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.quote_messages (lead_id, quote_id, shop_id, sender_type, sender_id, body)
  VALUES (v_quote.lead_id, v_quote.id, v_quote.shop_id, v_role, v_uid, v_body)
  RETURNING id INTO v_message_id;

  RETURN jsonb_build_object('ok', true, 'message_id', v_message_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.clone_vehicle_template(p_template_id uuid, p_shop_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id      uuid := auth.uid();
  v_caller_role    text;
  v_template       vehicles%ROWTYPE;
  v_shop_id        uuid;
  v_new_vehicle_id uuid;
  v_new_group_id   uuid;
  v_new_part_id    uuid;
  v_group          RECORD;
  v_part           RECORD;
  v_group_map      jsonb;
  v_created        jsonb := '[]'::jsonb;
  v_skipped        jsonb := '[]'::jsonb;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Only admins can push vehicle templates'
      USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_caller_role FROM profiles WHERE id = v_caller_id;

  IF v_caller_role IS NULL OR v_caller_role <> 'admin' THEN
    RAISE EXCEPTION 'Only admins can push vehicle templates'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public.assert_admin_mfa(v_caller_id);

  SELECT *
  INTO v_template
  FROM vehicles
  WHERE id = p_template_id
    AND is_template = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Template not found';
  END IF;

  FOREACH v_shop_id IN ARRAY p_shop_ids LOOP
    IF EXISTS (
      SELECT 1
      FROM vehicles
      WHERE shop_id = v_shop_id
        AND template_source_id = p_template_id
    ) THEN
      v_skipped := v_skipped || to_jsonb(v_shop_id);
      CONTINUE;
    END IF;

    v_new_vehicle_id := gen_random_uuid();

    INSERT INTO vehicles (
      id, shop_id, name, year, make, model, status,
      front_image_path, rear_image_path, is_template, template_source_id
    )
    VALUES (
      v_new_vehicle_id, v_shop_id, v_template.name, v_template.year,
      v_template.make, v_template.model, 'draft', v_template.front_image_path,
      v_template.rear_image_path, false, p_template_id
    );

    v_group_map := '{}'::jsonb;

    FOR v_group IN
      SELECT * FROM part_groups WHERE vehicle_id = p_template_id
    LOOP
      v_new_group_id := gen_random_uuid();
      INSERT INTO part_groups (id, vehicle_id, name, sort_order)
      VALUES (v_new_group_id, v_new_vehicle_id, v_group.name, v_group.sort_order);
      v_group_map := v_group_map || jsonb_build_object(v_group.id::text, v_new_group_id::text);
    END LOOP;

    FOR v_part IN
      SELECT * FROM vehicle_parts WHERE vehicle_id = p_template_id
    LOOP
      v_new_part_id := gen_random_uuid();

      INSERT INTO vehicle_parts (
        id, vehicle_id, name, view, svg_path, alt_view_svg_path,
        part_cost, paint_price, allow_send_parts, lead_time_days,
        sort_order, group_id, highlight_color, ship_size, external_url
      )
      VALUES (
        v_new_part_id, v_new_vehicle_id, v_part.name, v_part.view,
        v_part.svg_path, v_part.alt_view_svg_path, 0, 0,
        v_part.allow_send_parts, 7, v_part.sort_order,
        CASE
          WHEN v_part.group_id IS NULL THEN NULL
          ELSE (v_group_map ->> v_part.group_id::text)::uuid
        END,
        v_part.highlight_color, v_part.ship_size, v_part.external_url
      );

      INSERT INTO part_paint_styles (part_id, name, image_path, price, sort_order)
      SELECT v_new_part_id, name, image_path, 0, sort_order
      FROM part_paint_styles
      WHERE part_id = v_part.id;

      INSERT INTO part_options (part_id, name, description, price, sort_order)
      SELECT v_new_part_id, name, description, 0, sort_order
      FROM part_options
      WHERE part_id = v_part.id;
    END LOOP;

    v_created := v_created || jsonb_build_object(
      'shop_id', v_shop_id,
      'vehicle_id', v_new_vehicle_id
    );
  END LOOP;

  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. profiles: an admin may read their own row before verifying MFA
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS admin_select_own_profile ON public.profiles;
CREATE POLICY admin_select_own_profile
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = auth.uid() AND role = 'admin');

COMMIT;
