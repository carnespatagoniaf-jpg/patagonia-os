-- Pruebas de la migración 277 (turno del puente de WhatsApp). Se deshace.
\set ON_ERROR_STOP 1
begin;

delete from public.whatsapp_bridge_lease;

set local role service_role;
do $$
begin
  if not public.whatsapp_bridge_claim('servidor', 45) then raise exception 'el primero no tomó el turno'; end if;
  if not public.whatsapp_bridge_claim('servidor', 45) then raise exception 'no pudo renovar su turno'; end if;
  if public.whatsapp_bridge_claim('pc', 45) then raise exception 'la PC le sacó el turno al servidor'; end if;
  if public.whatsapp_bridge_claim('', 45) then raise exception 'tomó el turno sin nombre'; end if;
end $$;
reset role;

-- El servidor dejó de renovar: la PC lo toma.
update public.whatsapp_bridge_lease set until = now() - interval '1 second';
set local role service_role;
do $$
begin
  if not public.whatsapp_bridge_claim('pc', 45) then raise exception 'la reserva no tomó un turno vencido'; end if;
  if public.whatsapp_bridge_claim('servidor', 45) then raise exception 'el servidor volvió y se lo sacó'; end if;
  -- Al apagarse prolijo lo suelta y el otro lo toma enseguida.
  perform public.whatsapp_bridge_release('pc');
  if not public.whatsapp_bridge_claim('servidor', 45) then raise exception 'no se liberó al soltarlo'; end if;
  -- Soltar con otro nombre no hace nada.
  perform public.whatsapp_bridge_release('pc');
  if public.whatsapp_bridge_claim('pc', 45) then raise exception 'soltó el turno de otro'; end if;
end $$;
reset role;

-- El público no puede tocarlo.
set local role anon;
do $$
begin
  begin
    perform public.whatsapp_bridge_claim('x', 45);
    raise exception 'anon tomó el turno';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

rollback;
