-- Vuelve atrás la 242: la venta a cuenta deja de restar unidades.
drop trigger if exists customer_charge_packages on public.inventory_movements;
drop trigger if exists customer_charge_void_packages on public.customer_charges;
drop function if exists public.customer_charge_packages();
drop function if exists public.customer_charge_void_packages();
delete from public.schema_migrations where version = '242_venta_cuenta_resta_unidad';
