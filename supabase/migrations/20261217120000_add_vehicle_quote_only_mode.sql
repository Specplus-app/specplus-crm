/*
# Opt-in "Request a Quote" mode for gallery vehicles

Adds `vehicles.quote_only` (boolean, NOT NULL, default false).

- false (the default, and the value every existing vehicle gets): the gallery
  vehicle works exactly as before. Customers see configured prices and submit a
  priced build. No existing price or setting changes.
- true: customers still pick the vehicle and tap its hotspots, but see no
  prices or totals. Each selected part is submitted unpriced (`priced: false`,
  `quote_request: true` in the lead's selected_parts JSON) with the customer's
  choice (supply a new part / paint my part), optional notes and optional
  example photos. The shop prices each part from the lead.

No other schema change is needed:
- Example photos use the existing private `customer-uploads` bucket and the
  existing request-bound upload key (`<shop id>/<upload ref>/<uuid>.<ext>`,
  20261125120000_bind_customer_photos_to_requests.sql). Shop staff read them
  through the existing shop-folder Storage policy, as for custom builds.
- The per-part photo list (`reference_image_paths`) lives inside the lead's
  selected_parts JSON. get_public_quote() already rebuilds parts from an
  allow-list that excludes notes and reference photos, so customers' quote
  links expose nothing new.
- vehicles already has table-level SELECT for anon (published vehicles only,
  via RLS) and UPDATE for authenticated shop staff (own shop, via RLS), so the
  new column follows the existing policies. clone_vehicle_template() lists its
  columns explicitly, so cloned vehicles start in the default priced mode.
*/

ALTER TABLE public.vehicles
  ADD COLUMN IF NOT EXISTS quote_only boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.vehicles.quote_only IS
  'When true, the public gallery hides prices for this vehicle and submits selected parts unpriced for the shop to quote.';
