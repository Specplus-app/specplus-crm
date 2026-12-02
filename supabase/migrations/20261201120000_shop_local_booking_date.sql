/*
# Shop-local booking date cutoff

Customer calendar booking (get_public_schedule, request_schedule_calendar_date,
book_schedule_date) decided "today" with current_date, i.e. the database's UTC
date. On a South Carolina evening UTC is already tomorrow, so the earliest
bookable date jumped a day early and the window's last day moved with it.

This migration:
  - adds shop_schedule_settings.timezone (an IANA name, default 'UTC'). Shops
    without a settings row, and every existing row, resolve to 'UTC', which
    is exactly the previous current_date behavior on the hosted database, so
    no shop's window changes until its staff choose a timezone.
  - computes the customer window from the shop's local date:
      earliest = shop-local today + 1, latest = shop-local today + window.
    schedule_calendar_date_problem (server validation for requests and
    instant bookings) and get_public_schedule (the bounds the customer
    calendar shows) both use the same helper, so they always agree.
  - adds set_schedule_timezone for staff (same authorization and
    availability lock as set_schedule_booking_window).

Booked dates stay date-only values. Existing requests, reservations, offers
and the booking workflow are not touched; staff-side date checks
(schedule_start_date_is_open, blocking past dates) are unchanged.
*/

BEGIN;

ALTER TABLE public.shop_schedule_settings
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'UTC';

-- ===========================================================================
-- Helpers (not executable by clients)
-- ===========================================================================

-- A name Postgres knows (IANA tz database); abbreviations/offsets are not names.
CREATE OR REPLACE FUNCTION public.schedule_timezone_is_valid(p_timezone text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT p_timezone IS NOT NULL AND length(p_timezone) BETWEEN 1 AND 64
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names t WHERE t.name = p_timezone);
$$;

-- The shop's timezone; 'UTC' (the previous behavior) without a settings row.
CREATE OR REPLACE FUNCTION public.schedule_shop_timezone(p_shop_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT coalesce((SELECT nullif(s.timezone, '') FROM public.shop_schedule_settings s WHERE s.shop_id = p_shop_id), 'UTC');
$$;

-- The shop's local calendar date at instant p_at.
CREATE OR REPLACE FUNCTION public.schedule_shop_today(p_shop_id uuid, p_at timestamptz)
RETURNS date
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (p_at AT TIME ZONE public.schedule_shop_timezone(p_shop_id))::date;
$$;

-- The customer calendar window at instant p_at: tomorrow through today +
-- the booking window, in the shop's local dates. The single source for both
-- the bounds shown to customers and the server's validation.
CREATE OR REPLACE FUNCTION public.schedule_calendar_bounds(p_shop_id uuid, p_at timestamptz,
  OUT earliest date, OUT latest date)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT t.today + 1, t.today + public.schedule_booking_window_days(p_shop_id)
  FROM (SELECT public.schedule_shop_today(p_shop_id, p_at) AS today) t;
$$;

-- Why a customer can't request this calendar date at instant p_at, or NULL.
CREATE OR REPLACE FUNCTION public.schedule_calendar_date_problem(p_shop_id uuid, p_date date, p_at timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_date IS NULL THEN 'invalid_date'
    WHEN p_date < b.earliest THEN 'date_passed'
    WHEN p_date > b.latest THEN 'outside_window'
    WHEN public.schedule_date_is_blocked(p_shop_id, p_date) THEN 'date_blocked'
  END
  FROM public.schedule_calendar_bounds(p_shop_id, p_at) b;
$$;

-- Replaces the 20261028120000 version (UTC current_date); same signature, so
-- request_schedule_calendar_date and book_schedule_date pick it up unchanged.
CREATE OR REPLACE FUNCTION public.schedule_calendar_date_problem(p_shop_id uuid, p_date date)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT public.schedule_calendar_date_problem(p_shop_id, p_date, now());
$$;

-- ===========================================================================
-- Staff setting
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.set_schedule_timezone(p_shop_id uuid, p_timezone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  PERFORM public.schedule_authorize_shop(v_uid, p_shop_id);
  IF NOT public.schedule_timezone_is_valid(p_timezone) THEN
    RAISE EXCEPTION 'Choose a valid time zone.' USING ERRCODE = 'check_violation';
  END IF;
  -- Moving "today" moves the window, like changing its length.
  PERFORM public.schedule_lock_availability(p_shop_id, true);
  INSERT INTO public.shop_schedule_settings AS s (shop_id, timezone, updated_by, updated_at)
  VALUES (p_shop_id, p_timezone, v_uid, now())
  ON CONFLICT (shop_id) DO UPDATE SET timezone = EXCLUDED.timezone,
    updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  RETURN jsonb_build_object('ok', true, 'timezone', p_timezone);
END;
$$;

-- ===========================================================================
-- Customer-safe scheduling state (replaces the 20261111120000 version): the
-- calendar bounds now come from schedule_calendar_bounds (shop-local dates).
-- Nothing else changes.
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.get_public_schedule(p_token uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quote public.quotes%ROWTYPE;
  v_current public.quotes%ROWTYPE;
  v_offer public.schedule_offers%ROWTYPE;
  v_deposit public.lead_deposits%ROWTYPE;
  v_lead_status text;
  v_is_current boolean;
  v_booked boolean;
  v_earliest date;
  v_latest date;
  v_calendar jsonb;
  v_unavailable boolean;
BEGIN
  IF p_token IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_quote FROM public.quotes q WHERE q.public_token = p_token AND q.status <> 'draft';
  IF NOT FOUND OR v_quote.superseded_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  v_current := public.schedule_current_quote(v_quote.lead_id);
  v_is_current := v_current.id = v_quote.id AND v_quote.status = 'approved';
  SELECT l.status INTO v_lead_status FROM public.leads l WHERE l.id = v_quote.lead_id;
  v_booked := EXISTS (SELECT 1 FROM public.schedule_reservations r WHERE r.lead_id = v_quote.lead_id AND r.status = 'active');

  IF v_is_current THEN
    SELECT * INTO v_offer FROM public.schedule_offers o
    WHERE o.lead_id = v_quote.lead_id AND o.status = 'active' AND o.quote_id = v_quote.id;
  END IF;

  -- A read-only (billing) shop takes no new bookings: no calendar, just a
  -- generic "booking unavailable" flag (no billing details).
  v_unavailable := v_is_current AND v_offer.id IS NULL AND NOT v_booked
    AND v_lead_status NOT IN ('in_progress', 'completed', 'lost', 'archived')
    AND public.schedule_shop_is_read_only(v_quote.shop_id);

  IF v_is_current AND v_offer.id IS NULL AND NOT v_booked AND NOT v_unavailable
     AND v_lead_status NOT IN ('in_progress', 'completed', 'lost', 'archived') THEN
    SELECT b.earliest, b.latest INTO v_earliest, v_latest FROM public.schedule_calendar_bounds(v_quote.shop_id, now()) b;
    v_calendar := jsonb_build_object(
      'earliest', v_earliest,
      'latest', v_latest,
      'blocked_dates', coalesce((
        SELECT jsonb_agg(b.blocked_date ORDER BY b.blocked_date) FROM public.shop_blocked_dates b
        WHERE b.shop_id = v_quote.shop_id AND b.blocked_date BETWEEN v_earliest AND v_latest
      ), '[]'::jsonb)
    );
  END IF;

  IF v_booked THEN
    SELECT * INTO v_deposit FROM public.lead_deposits d WHERE d.lead_id = v_quote.lead_id AND d.requested;
  END IF;

  RETURN jsonb_build_object(
    'can_request', v_offer.id IS NOT NULL OR v_calendar IS NOT NULL,
    'offer', CASE WHEN v_offer.id IS NULL THEN NULL ELSE jsonb_build_object(
      'note', v_offer.customer_note,
      'is_reschedule', v_offer.is_reschedule,
      'options', (SELECT jsonb_agg(jsonb_build_object('id', o.id, 'start_date', o.start_date,
                    'available', public.schedule_start_date_is_open(o.start_date) AND NOT public.schedule_date_is_blocked(o.shop_id, o.start_date))
                  ORDER BY o.start_date)
                  FROM public.schedule_offer_options o WHERE o.offer_id = v_offer.id)
    ) END,
    'calendar', v_calendar,
    'booking_unavailable', coalesce(v_unavailable, false),
    'request', (SELECT jsonb_build_object('option_id', r.option_id, 'start_date', r.start_date, 'requested_at', r.requested_at,
                  'source', r.source,
                  'available', public.schedule_start_date_is_open(r.start_date) AND NOT public.schedule_date_is_blocked(r.shop_id, r.start_date))
                FROM public.schedule_requests r
                WHERE v_is_current AND r.lead_id = v_quote.lead_id AND r.status = 'pending'
                  AND ((v_offer.id IS NOT NULL AND r.offer_id = v_offer.id)
                    OR (v_offer.id IS NULL AND r.source = 'calendar' AND r.quote_id = v_quote.id))),
    'booking', (SELECT jsonb_build_object('start_date', r.start_date, 'estimated_ready_date', r.estimated_ready_date)
                FROM public.schedule_reservations r
                WHERE r.lead_id = v_quote.lead_id AND r.status = 'active'),
    'deposit', CASE WHEN v_deposit.lead_id IS NULL THEN NULL ELSE jsonb_build_object(
      'status', public.deposit_status_of(v_deposit),
      'amount', v_deposit.amount,
      'payment_url', CASE WHEN public.deposit_url_is_safe(v_deposit.payment_url) THEN v_deposit.payment_url END,
      'instructions', v_deposit.instructions
    ) END
  );
END;
$$;


-- ===========================================================================
-- Grants
-- ===========================================================================

REVOKE ALL ON FUNCTION public.schedule_timezone_is_valid(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schedule_shop_timezone(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schedule_shop_today(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schedule_calendar_bounds(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schedule_calendar_date_problem(uuid, date, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schedule_calendar_date_problem(uuid, date) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.set_schedule_timezone(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_schedule_timezone(uuid, text) TO authenticated;

COMMIT;
