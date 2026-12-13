-- Package weight and size per product, read by the Shipping Saver to price labels.
-- Only adds four empty columns; nothing existing changes.
alter table public.products add column if not exists weight_lb numeric(10, 2);
alter table public.products add column if not exists length_in numeric(10, 2);
alter table public.products add column if not exists width_in numeric(10, 2);
alter table public.products add column if not exists height_in numeric(10, 2);
