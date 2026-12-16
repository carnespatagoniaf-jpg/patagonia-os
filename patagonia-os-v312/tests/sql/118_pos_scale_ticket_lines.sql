begin;

-- check-migrations.sh aplica todo el historial desde cero antes de este archivo.
-- La 118 debe reconocer la inserción previa aun si el archivo usa CRLF.
do $$
declare
  v_definition text;
begin
  v_definition := pg_get_functiondef('public.create_pos_sale(uuid,jsonb,jsonb,uuid,numeric,numeric,uuid)'::regprocedure);
  if position('scale_amount' in v_definition) = 0
     or position('scale_ticket' in v_definition) = 0 then
    raise exception 'La migración 118 no incorporó el importe y ticket de balanza';
  end if;
end $$;

rollback;
