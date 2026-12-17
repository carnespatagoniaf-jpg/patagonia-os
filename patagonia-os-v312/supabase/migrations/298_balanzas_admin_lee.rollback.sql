alter policy scale_sellers_admin on public.scale_sellers using (exists (select 1 from public.platform_admins where user_id = (select auth.uid())));
alter policy scale_item_costs_admin on public.scale_item_costs using (exists (select 1 from public.platform_admins where user_id = (select auth.uid())));
alter policy scale_quote_costs_admin on public.scale_quote_costs using (exists (select 1 from public.platform_admins where user_id = (select auth.uid())));
