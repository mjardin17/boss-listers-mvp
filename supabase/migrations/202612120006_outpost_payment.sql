-- Additive: orders and order_items retain their existing tenant RLS policies.
alter table public.orders add column if not exists ads_ref text;
create index if not exists orders_ads_ref on public.orders(tenant_id,ads_ref) where ads_ref is not null;

-- The signed Stripe webhook is the only caller. Order, line and shared inventory
-- commit together. Duplicate events for a Checkout Session are a no-op.
create or replace function public.outpost_record_payment(owner_id uuid,payment jsonb)
returns boolean language plpgsql security invoker set search_path=public as $$
declare
  tracking jsonb := payment->'tracking';
  shipping jsonb := payment->'address';
  external_id text := payment->>'id';
  units int := (payment->>'units')::int;
  subtotal numeric := (payment->>'subtotal')::numeric;
  new_id uuid;
  item_title text;
  sold boolean;
begin
  if external_id is null or units is null or units not between 1 and 99 or subtotal is null or subtotal<0 then
    raise exception 'Invalid checkout';
  end if;
  insert into orders(tenant_id,marketplace,marketplace_order_id,order_status,total_price,currency,sold_at,
    buyer_name,buyer_email,ship_address_line1,ship_address_line2,ship_address_city,ship_address_state,ship_address_postal_code,ship_address_country,
    ads_ref,utm_source,utm_medium,utm_campaign,raw_data)
  values(owner_id,'store',external_id,'paid',(payment->>'total')::numeric,'USD',(payment->>'soldAt')::timestamptz,
    payment->>'name',payment->>'email',shipping->>'line1',shipping->>'line2',shipping->>'city',shipping->>'state',shipping->>'postal_code',shipping->>'country',
    tracking->>'ref',tracking->>'utm_source',tracking->>'utm_medium',tracking->>'utm_campaign',tracking)
  on conflict (tenant_id,marketplace,marketplace_order_id) do nothing returning id into new_id;
  if new_id is null then return false; end if;
  select title into strict item_title from products where tenant_id=owner_id and sku=payment->>'sku' for update;
  insert into order_items(tenant_id,order_id,sku,title,unit_price,quantity,subtotal)
  values(owner_id,new_id,payment->>'sku',item_title,round(subtotal/units,2),units,subtotal);
  select applied into sold from public.record_sale(owner_id,payment->>'sku',units,'store','outpost:'||external_id,'Outpost checkout');
  if sold is not true then raise exception 'Failed inventory update'; end if;
  return true;
end $$;
revoke all on function public.outpost_record_payment(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.outpost_record_payment(uuid,jsonb) to service_role;
