-- Productos (la pantalla de precios que ve también el cajero) dividida por categoría, y la hoja de códigos
-- para la pared (dueño 06/12: "en productos no se ve dividido por categoría" + "exportar para imprimir y pegarlo
-- en una pared por los códigos").
--
-- Esa pantalla lee products_price_list (los cajeros no leen products, 051), que no traía la categoría.
-- Se suma category_id AL FINAL de la vista (create or replace view solo permite agregar columnas al final).
-- Igual que la 244: se toma la definición viva de cada base y se le agrega la columna, así no se pisa nada
-- que una base tenga distinto. La vista ya filtra por current_company_id() adentro (031) y eso no cambia.
-- product_categories ya la lee cualquier usuario de la empresa (045). No cambia ningún dato.
do $mig$
declare
  v_def text;
begin
  v_def := pg_get_viewdef('public.products_price_list'::regclass);
  if v_def ~ '\mcategory_id\M' then
    return;
  end if;
  if position(E'\n   FROM products' in v_def) = 0 or position('current_company_id()' in v_def) = 0 then
    raise exception 'products_price_list no tiene la forma esperada';
  end if;
  execute 'create or replace view public.products_price_list as '
    || replace(rtrim(v_def, '; '), E'\n   FROM products', E',\n    category_id\n   FROM products');
end
$mig$;

insert into public.schema_migrations (version) values ('290_lista_precios_categoria') on conflict do nothing;
